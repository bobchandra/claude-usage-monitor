import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { dashboard, login } from "./views.mjs";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const SESSION_AGE = 7 * DAY;
const SESSION_COOKIE = "__Host-monitor";
const ID = /^[a-zA-Z0-9_-]{1,200}$/;
const THREAD_URL = /^https:\/\/claude\.ai\/(?:chat|cowork)\/[a-zA-Z0-9-]+$/;
const EVENT_TYPES = new Set([
  "api_request", "api_error", "tool_result", "tool_decision", "user_prompt", "assistant_response",
]);
const COST_COLUMNS = `
  SUM(cost) AS cost,
  COUNT(*) FILTER (WHERE kind = 'api_request') AS requests,
  COUNT(*) FILTER (WHERE kind = 'api_request' AND cost IS NULL) AS unpriced
`;
const TOKEN_COLUMNS = `
  SUM(input) AS input, SUM(output) AS output,
  SUM(cache_read) AS cache_read, SUM(cache_create) AS cache_create
`;
const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

const digest = (value) => createHash("sha256").update(value).digest();
const hash = (value) => digest(value).toString("hex");
const matches = (actual, expected) =>
  typeof actual === "string" && typeof expected === "string" && expected.length >= 32 &&
  timingSafeEqual(digest(actual), digest(expected));
const json = (value, status = 200, headers = {}) =>
  Response.json(value, { status, headers: { ...SECURITY_HEADERS, ...headers } });
const query = (env, sql, ...values) => env.DB.prepare(sql).bind(...values);

class RequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

async function readJson(request, limit = 2_000_000) {
  if (!request.body || Number(request.headers.get("Content-Length")) > limit) {
    throw new RequestError("Invalid or oversized request");
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let body = "";
  try {
    for (let result = await reader.read(); !result.done; result = await reader.read()) {
      length += result.value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new RequestError("Payload too large", 413);
      }
      body += decoder.decode(result.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode());
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError("Invalid JSON");
  } finally {
    reader.releaseLock();
  }
}

function scalar(value) {
  return value?.stringValue ?? value?.intValue ?? value?.doubleValue ?? value?.boolValue;
}

function attributes(list) {
  return Object.fromEntries((Array.isArray(list) ? list : []).map(({ key, value }) => [key, scalar(value)]));
}

function positive(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function eventTimestamp(record, attrs, received) {
  if (attrs["event.timestamp"]) return Date.parse(attrs["event.timestamp"]);
  const nanos = String(record.timeUnixNano || record.observedTimeUnixNano || "");
  return /^\d{1,22}$/.test(nanos) && BigInt(nanos) > 0n ? Number(BigInt(nanos) / 1_000_000n) : received;
}

async function ingest(request, env) {
  if (!env.INGEST_TOKEN || !matches(request.headers.get("Authorization"), "Bearer " + env.INGEST_TOKEN) ||
      env.INGEST_TOKEN.length < 32) {
    return json({ error: "Unauthorized" }, 401);
  }
  if (!/^application\/json\b/i.test(request.headers.get("Content-Type") || "")) {
    return json({ error: "Use OTLP HTTP/JSON" }, 415);
  }
  const payload = await readJson(request);
  if (!Array.isArray(payload?.resourceLogs)) throw new RequestError("Expected OTLP resourceLogs");
  const received = Date.now();
  const statements = [];
  let count = 0;

  for (const resource of payload.resourceLogs) {
    const resourceAttrs = attributes(resource.resource?.attributes);
    for (const scope of resource.scopeLogs ?? resource.instrumentationLibraryLogs ?? []) {
      for (const log of scope.logRecords ?? []) {
        if (++count > 1000) throw new RequestError("At most 1000 events per request", 413);
        const attrs = { ...resourceAttrs, ...attributes(log.attributes) };
        const organization = attrs["organization.id"];
        if (env.CLAUDE_ORG_ID && organization && organization !== env.CLAUDE_ORG_ID) {
          throw new RequestError("Organization mismatch", 403);
        }
        const kind = String(log.eventName || attrs["event.name"] || scalar(log.body) || "")
          .replace(/^claude_(?:code|cowork)\./, "");
        if (!EVENT_TYPES.has(kind)) continue;
        const ts = eventTimestamp(log, attrs, received);
        if (!Number.isSafeInteger(ts) || Math.abs(ts) > 8_640_000_000_000_000) {
          throw new RequestError("Invalid event timestamp");
        }
        const session = String(attrs["session.id"] || "").slice(0, 200) || "unattributed";
        const prompt = String(attrs["prompt.id"] || "").slice(0, 200);
        const model = String(attrs.model || "").slice(0, 200);
        const tool = String(attrs.tool_name || "").slice(0, 200);
        const isRequest = kind === "api_request";
        const cost = isRequest ? positive(attrs.cost_usd) : null;
        const input = isRequest ? positive(attrs.input_tokens) ?? 0 : 0;
        const output = isRequest ? positive(attrs.output_tokens) ?? 0 : 0;
        const cacheRead = isRequest ? positive(attrs.cache_read_tokens) ?? 0 : 0;
        const cacheWrite = isRequest
          ? positive(attrs.cache_creation_tokens) ??
            ((positive(attrs.cache_creation_5m_tokens) ?? 0) + (positive(attrs.cache_creation_1h_tokens) ?? 0))
          : 0;
        const success = attrs.success === false || attrs.success === "false" ? 0 :
          attrs.success === true || attrs.success === "true" ? 1 : null;
        const id = hash(JSON.stringify(isRequest && attrs.request_id
          ? [organization || "", kind, attrs.request_id]
          : [organization || "", kind, session, prompt, model, tool, attrs.tool_use_id,
            attrs["event.sequence"], log.traceId, log.spanId,
            attrs["event.timestamp"] || log.timeUnixNano || log.observedTimeUnixNano || ts,
            cost, input, output, cacheRead, cacheWrite, success]));
        statements.push(query(env, `
          INSERT OR IGNORE INTO events
          (id, ts, received, kind, session, prompt, model, tool, cost, input, output, cache_read, cache_create, success)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, id, ts, received, kind, session, prompt, model, tool, cost, input, output, cacheRead, cacheWrite, success));
      }
    }
  }
  let inserted = 0;
  for (let offset = 0; offset < statements.length; offset += 80) {
    const results = await env.DB.batch(statements.slice(offset, offset + 80));
    for (const result of results) inserted += result.meta.changes;
  }
  return json({ partialSuccess: {}, accepted: statements.length, inserted });
}

function timeFilter(params, name, fallback) {
  const raw = params.get(name);
  if (raw === null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > 8_640_000_000_000_000) {
    throw new RequestError("Invalid interval");
  }
  return value;
}

async function summary(url, env) {
  const now = Date.now();
  const from = timeFilter(url.searchParams, "from", now - 30 * DAY);
  const to = timeFilter(url.searchParams, "to", now + 1);
  if (to <= from) throw new RequestError("End must be after start");
  const page = Math.min(10_000, Math.max(0, Math.floor(Number(url.searchParams.get("page")) || 0)));
  const search = (url.searchParams.get("q") || "").trim().slice(0, 200);
  const filter = `
    FROM events e LEFT JOIN titles t ON t.session = e.session
    WHERE ts >= ? AND ts < ?
      AND (
        e.session = ?
        OR (
          NOT EXISTS (SELECT 1 FROM events WHERE session = ?)
          AND (instr(lower(coalesce(t.title, '')), lower(?)) > 0 OR instr(lower(e.session), lower(?)) > 0)
        )
      )
  `;
  const interval = [from, to, search, search, search, search];
  const [rolling, totals, threads, prompts, models, tools, events, history, latest, threshold, alerts, imports] =
    (await env.DB.batch([
      query(env, `
        SELECT SUM(cost) FILTER (WHERE ts >= ?) AS m5,
               SUM(cost) FILTER (WHERE ts >= ?) AS m15, SUM(cost) AS m60
        FROM events WHERE kind = 'api_request' AND ts >= ? AND ts <= ?
      `, now - 300_000, now - 900_000, now - HOUR, now),
      query(env, `SELECT ${COST_COLUMNS}, ${TOKEN_COLUMNS} ${filter}`, ...interval),
      query(env, `
        SELECT e.session, t.title, t.url, MAX(ts) AS last_seen, ${COST_COLUMNS}, ${TOKEN_COLUMNS},
               COUNT(*) FILTER (WHERE kind = 'tool_result') AS tools
        ${filter} GROUP BY e.session ORDER BY cost DESC, last_seen DESC LIMIT 100
      `, ...interval),
      query(env, `
        SELECT e.session, t.title, prompt, ${COST_COLUMNS},
               COUNT(*) FILTER (WHERE kind = 'tool_result') AS tools
        ${filter} AND prompt <> '' GROUP BY e.session, prompt ORDER BY cost DESC LIMIT 100
      `, ...interval),
      query(env, `
        SELECT model, ${COST_COLUMNS}, ${TOKEN_COLUMNS}
        ${filter} AND kind = 'api_request' GROUP BY model ORDER BY cost DESC LIMIT 100
      `, ...interval),
      query(env, `
        SELECT e.session, t.title, tool, COUNT(*) AS calls,
               COUNT(*) FILTER (WHERE success = 0) AS failures
        ${filter} AND kind = 'tool_result' GROUP BY e.session, tool ORDER BY calls DESC LIMIT 100
      `, ...interval),
      query(env, `
        SELECT ts, kind, e.session, t.title, prompt, model, tool, cost
        ${filter} ORDER BY ts DESC, id LIMIT 101 OFFSET ?
      `, ...interval, 100 * page),
      query(env, `
        SELECT strftime('%Y-%m-%d %H:00', ts/1000, 'unixepoch') AS hour, SUM(cost) AS cost, COUNT(*) AS requests
        ${filter} AND kind = 'api_request' GROUP BY hour ORDER BY hour DESC LIMIT 744
      `, ...interval),
      query(env, "SELECT MAX(received) AS received FROM events"),
      query(env, "SELECT value FROM settings WHERE key = 'hourly_threshold'"),
      query(env, "SELECT ts, status, detail FROM alerts ORDER BY ts DESC LIMIT 30"),
      query(env, "SELECT id, ts, source, kind FROM imports ORDER BY ts DESC LIMIT 50"),
    ])).map((result) => result.results);
  return {
    from, to, now, page, search, rolling: rolling[0], totals: totals[0], threads, prompts, models, tools,
    events: events.slice(0, 100), hasMoreEvents: events.length > 100, history: history.reverse(),
    latest: latest[0].received, threshold: threshold[0].value, alerts, imports, emailEnabled: emailEnabled(env),
  };
}

const sessionToken = (request) => request.headers.get("Cookie")
  ?.match(new RegExp("(?:^|;\\s*)" + SESSION_COOKIE + "=([a-f0-9]{64})(?:;|$)"))?.[1];

function cookie(value, maxAge) {
  return `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Strict`;
}

async function signIn(request, env) {
  if (!(env.DASHBOARD_PASSWORD?.length >= 32)) return json({ error: "Dashboard secret is missing" }, 503);
  const { password } = await readJson(request, 2048) || {};
  const now = Date.now();
  const gate = await query(env, `
    INSERT INTO gates VALUES ('login', ?)
    ON CONFLICT(key) DO UPDATE SET until_ts = excluded.until_ts WHERE gates.until_ts <= ?
  `, now + 2000, now).run();
  if (!gate.meta.changes) return json({ error: "Wait two seconds and try again" }, 429);
  if (!matches(password, env.DASHBOARD_PASSWORD)) return json({ error: "Incorrect dashboard password" }, 401);
  const token = randomBytes(32).toString("hex");
  await env.DB.batch([
    query(env, "DELETE FROM auth_sessions WHERE expires <= ?", now),
    query(env, "INSERT INTO auth_sessions VALUES (?, ?)", hash(token), now + SESSION_AGE),
  ]);
  return json({ ok: true }, 200, { "Set-Cookie": cookie(token, SESSION_AGE / 1000) });
}

async function saveTitle(request, env) {
  const { session, title, url = "" } = await readJson(request, 4096) || {};
  if (typeof session !== "string" || !ID.test(session) || session === "unattributed" ||
      typeof title !== "string" || !title.trim() || title.length > 500 ||
      typeof url !== "string" || (url && !THREAD_URL.test(url))) {
    throw new RequestError("Enter a telemetry session ID, title, and optional Claude conversation link");
  }
  await query(env, "INSERT OR REPLACE INTO titles VALUES (?, ?, ?)", session, title.trim(), url).run();
  return json({ ok: true });
}

async function saveImport(request, env) {
  const { kind, source, data } = await readJson(request) || {};
  if (!Array.isArray(data) || !data.length || !["conversation_metadata", "official_spend"].includes(kind)) {
    throw new RequestError("Provide a nonempty JSON array of records");
  }
  let values = data;
  if (kind === "conversation_metadata") {
    values = data.map((row) => {
      if (typeof row?.uuid !== "string" || !ID.test(row.uuid) || typeof row.name !== "string" || !row.name.trim()) {
        throw new RequestError("Each title record needs a UUID and a name");
      }
      return { uuid: row.uuid, name: row.name.trim().slice(0, 500) };
    });
  }
  const encoded = JSON.stringify(values);
  const id = hash(kind + encoded);
  const statements = [
    query(env, "INSERT OR IGNORE INTO imports VALUES (?, ?, ?, ?, ?)", id,
      Date.now(), String(source || "Manual import").slice(0, 500), kind, encoded),
  ];
  if (kind === "conversation_metadata") {
    // Preserve manually verified title mappings when imports overlap with them.
    statements.push(query(env, `
      INSERT OR IGNORE INTO titles
      SELECT value ->> '$.uuid', value ->> '$.name', 'https://claude.ai/chat/' || (value ->> '$.uuid')
      FROM json_each(?)
    `, encoded));
  }
  await env.DB.batch(statements);
  return json({ ok: true, id });
}

const emailEnabled = (env) => Boolean(env.HOSTINGER_API_TOKEN && env.MAILBOX_ID && env.ALERT_EMAIL);

async function checkAlerts(env, now) {
  if (!emailEnabled(env)) return;
  const midnight = Math.floor(now / DAY) * DAY;
  const digestDue = now >= midnight + 8 * HOUR && now < midnight + 9 * HOUR;
  const windows = [["Hourly estimate", now - HOUR, now + 1]];
  if (digestDue) windows.push(["Daily estimate", midnight - DAY, midnight]);
  const threshold = await query(env, "SELECT value FROM settings WHERE key = 'hourly_threshold'").first();
  for (const [label, from, to] of windows) {
    const key = `${label}:${midnight}`;
    if (await query(env, "SELECT key FROM alerts WHERE key = ?", key).first()) continue;
    const total = await query(env, `
      SELECT ${COST_COLUMNS} FROM events WHERE kind = 'api_request' AND ts >= ? AND ts < ?
    `, from, to).first();
    if (label === "Hourly estimate" && !(total.cost >= threshold.value)) continue;
    const top = (await query(env, `
      SELECT COALESCE(t.title, e.session) AS title, SUM(cost) AS cost
      FROM events e LEFT JOIN titles t ON t.session = e.session
      WHERE kind = 'api_request' AND ts >= ? AND ts < ?
      GROUP BY e.session ORDER BY cost DESC LIMIT 5
    `, from, to).all()).results;
    const money = (value) => value === null ? "Unknown" : "$" + value.toFixed(2);
    const detail = [
      `${label} from ${new Date(from).toISOString()} to ${new Date(to).toISOString()}`,
      `${money(total.cost)} across ${total.requests} requests (${total.unpriced} unpriced)`,
      ...top.map((thread) => `${thread.title}: ${money(thread.cost)}`),
    ].join("\n");
    const claim = await query(env, "INSERT OR IGNORE INTO alerts VALUES (?, ?, 'sending', ?)", key, now, detail).run();
    if (!claim.meta.changes) continue;
    let status = "failed";
    try {
      const response = await fetch(`https://api.mail.hostinger.com/api/v1/mailboxes/${encodeURIComponent(env.MAILBOX_ID)}/send`, {
        method: "POST",
        headers: { Authorization: "Bearer " + env.HOSTINGER_API_TOKEN, "Content-Type": "application/json" },
        body: JSON.stringify({ to: [env.ALERT_EMAIL], subject: "Claude usage monitor · " + label, text: detail }),
      });
      status = response.ok ? "accepted" : "failed";
    } finally {
      await query(env, "UPDATE alerts SET status = ? WHERE key = ?", status, key).run();
    }
  }
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const { pathname: path } = url;
      const { method } = request;
      if (path === "/health" && method === "GET") return json({ ok: true });
      if (path === "/v1/logs" && method === "POST") return await ingest(request, env);
      if (method === "POST" && request.headers.get("Origin") !== url.origin) {
        return json({ error: "Same-origin request required" }, 403);
      }
      if (path === "/auth/login" && method === "POST") return await signIn(request, env);
      const token = sessionToken(request);
      const auth = token && await query(env, "SELECT hash FROM auth_sessions WHERE hash = ? AND expires > ?",
        hash(token), Date.now()).first();
      if (path === "/" && method === "GET") {
        const nonce = randomBytes(24).toString("base64");
        return new Response(auth ? dashboard(nonce) : login(nonce), {
          headers: {
            ...SECURITY_HEADERS,
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
          },
        });
      }
      if (!auth) return json({ error: "Sign in required" }, 401);
      if (path === "/auth/logout" && method === "POST") {
        await query(env, "DELETE FROM auth_sessions WHERE hash = ?", hash(token)).run();
        return json({ ok: true }, 200, { "Set-Cookie": cookie("", 0) });
      }
      if (path === "/api/summary" && method === "GET") return json(await summary(url, env));
      if (path === "/api/title" && method === "POST") return await saveTitle(request, env);
      if (path === "/api/import" && method === "POST") return await saveImport(request, env);
      if (path === "/api/settings" && method === "POST") {
        const { threshold } = await readJson(request, 256) || {};
        if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 100_000) {
          throw new RequestError("Enter an hourly threshold between 0 and 100,000 USD");
        }
        await query(env, "UPDATE settings SET value = ? WHERE key = 'hourly_threshold'", threshold).run();
        return json({ ok: true });
      }
      if (path.startsWith("/api/import/") && method === "GET") {
        const record = await query(env, "SELECT data FROM imports WHERE id = ?", path.slice("/api/import/".length)).first();
        if (record) return new Response(record.data, {
          headers: { ...SECURITY_HEADERS, "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="import.json"' },
        });
      }
      return json({ error: "Not found" }, 404);
    } catch (error) {
      if (error instanceof RequestError) return json({ error: error.message }, error.status);
      return json({ error: "Request failed" }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(checkAlerts(env, event.scheduledTime));
  },
};
