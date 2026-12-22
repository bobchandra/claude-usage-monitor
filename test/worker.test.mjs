import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Script } from "node:vm";
import worker from "../worker.mjs";

const schema = await readFile(new URL("../migrations/0001_initial.sql", import.meta.url), "utf8");
const host = "https://monitor.example.com";
const now = Date.now();
const password = "p".repeat(64);
const ingestToken = "i".repeat(64);

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const env = {
    INGEST_TOKEN: ingestToken,
    DASHBOARD_PASSWORD: password,
    DB: {
      prepare(sql) {
        const statement = db.prepare(sql);
        return {
          bind(...params) {
            return {
              async first() { return statement.get(...params) ?? null; },
              async all() { return { results: statement.all(...params) }; },
              async run() { return { meta: statement.run(...params) }; },
              async execute() {
                return statement.columns().length
                  ? this.all()
                  : { ...(await this.run()), results: [] };
              },
            };
          },
        };
      },
      async batch(statements) {
        db.exec("BEGIN");
        try {
          const results = [];
          for (const statement of statements) results.push(await statement.execute());
          db.exec("COMMIT");
          return results;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
    },
  };
  return {
    db,
    fetch(path, options = {}) {
      const headers = { Origin: host, ...options.headers };
      const init = { method: options.method || (options.body ? "POST" : "GET"), headers };
      if (options.body) {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(options.body);
      }
      return worker.fetch(new Request(host + path, init), env);
    },
  };
}

async function signIn(app) {
  const response = await app.fetch("/auth/login", { body: { password } });
  assert.equal(response.status, 200);
  const cookie = response.headers.get("Set-Cookie");
  assert.match(cookie, /Secure; HttpOnly; SameSite=Strict/);
  return { Cookie: cookie.split(";")[0] };
}

function log(kind, session, time, fields = {}) {
  return {
    eventName: "claude_code." + kind,
    timeUnixNano: String(BigInt(time) * 1_000_000n),
    attributes: Object.entries({
      "session.id": session,
      "prompt.id": "prompt-a",
      prompt: "private prompt text",
      "user.email": "person@example.com",
      ...fields,
    }).map(([key, value]) => ({
      key, value: typeof value === "number" ? { doubleValue: value } : { stringValue: value },
    })),
  };
}

test("dashboard and ingestion require separate credentials", async () => {
  const app = setup();
  assert.equal((await app.fetch("/api/summary")).status, 401);
  assert.equal((await app.fetch("/v1/logs", { headers: { Authorization: "Bearer " + password }, body: {} })).status, 401);
  const unauthorized = await app.fetch("/auth/login", { headers: { Origin: "https://different.example.com" }, body: { password } });
  assert.equal(unauthorized.status, 403);
  const headers = await signIn(app);
  const page = await app.fetch("/", { headers });
  const html = await page.text();
  assert.match(html, /Investigate by thread and interval/);
  const script = html.match(/<script nonce="([^"]+)">([\s\S]+)<\/script>/);
  assert.ok(script);
  assert.ok(page.headers.get("Content-Security-Policy").includes("'nonce-" + script[1] + "'"));
  assert.doesNotThrow(() => new Script(script[2]));
  assert.equal((await app.fetch("/auth/logout", { headers, body: {} })).status, 200);
  assert.equal((await app.fetch("/api/summary", { headers })).status, 401);
});

test("counts only matching thread events inside the interval and deduplicates replay", async () => {
  const app = setup();
  const ingest = { Authorization: "Bearer " + ingestToken };
  const logs = [
    log("api_request", "thread-one", now - 1000, { request_id: "request-a", cost_usd: 0.12, cache_creation_5m_tokens: 10 }),
    log("api_request", "thread-one", now - 900, { request_id: "request-b" }),
    log("api_request", "thread-one", now - 800, { request_id: "request-c", cost_usd: 0 }),
    log("tool_result", "thread-one", now - 700, { tool_name: "Sample tool", success: "false" }),
    log("api_request", "thread-two", now - 600, { request_id: "request-d", cost_usd: 0.30 }),
    log("api_request", "thread-one", now - 400, { request_id: "request-e", cost_usd: 0.75 }),
  ];
  const body = { resourceLogs: [{ scopeLogs: [{ logRecords: logs }] }] };
  const first = await app.fetch("/v1/logs", { headers: ingest, body });
  assert.equal(first.status, 200);
  assert.equal((await first.json()).inserted, 6);
  const replay = await app.fetch("/v1/logs", { headers: ingest, body });
  assert.equal((await replay.json()).inserted, 0);
  assert.doesNotMatch(JSON.stringify(app.db.prepare("SELECT * FROM events").all()), /private prompt text|person@example.com/);

  const headers = await signIn(app);
  const saved = await app.fetch("/api/title", { headers, body: { session: "thread-one", title: "Documentation review" } });
  assert.equal(saved.status, 200);
  const other = await app.fetch("/api/title", { headers, body: { session: "thread-two", title: "Reference to thread-one" } });
  assert.equal(other.status, 200);
  for (const q of ["documentation", "thread-one"]) {
    const params = new URLSearchParams({ q, from: now - 1000, to: now - 400 });
    const response = await app.fetch("/api/summary?" + params, { headers });
    const summary = await response.json();
    assert.equal(response.status, 200, JSON.stringify(summary));
    assert.equal(summary.totals.cost, 0.12);
    assert.equal(summary.totals.requests, 3);
    assert.equal(summary.totals.unpriced, 1);
    assert.equal(summary.totals.cache_create, 10);
    assert.equal(summary.threads.length, 1);
    assert.equal(summary.threads[0].title, "Documentation review");
    assert.equal(summary.prompts[0].cost, 0.12);
    assert.equal(summary.tools[0].failures, 1);
    assert.equal(summary.history[0].cost, 0.12);
  }
});

test("conversation imports keep title metadata and preserve verified title mappings", async () => {
  const app = setup();
  const headers = await signIn(app);
  await app.fetch("/api/title", { headers, body: { session: "thread-one", title: "Verified title" } });
  const imported = await app.fetch("/api/import", { headers, body: {
    kind: "conversation_metadata", data: [
      { uuid: "thread-one", name: "Old title", messages: ["private transcript"] },
      { uuid: "thread-two", name: "Imported title" },
    ],
  } });
  assert.equal(imported.status, 200);
  assert.equal(app.db.prepare("SELECT title FROM titles WHERE session = 'thread-one'").get().title, "Verified title");
  assert.equal(app.db.prepare("SELECT title FROM titles WHERE session = 'thread-two'").get().title, "Imported title");
  const { id } = await imported.json();
  const response = await app.fetch("/api/import/" + id, { headers });
  assert.doesNotMatch(await response.text(), /private transcript/);
});
