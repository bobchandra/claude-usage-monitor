const css = `
  :root { color-scheme: dark; font: 16px system-ui, sans-serif; background: #101722; color: #e6edf5; }
  body { margin: 0; }
  main { max-width: 75rem; margin: 2rem auto; padding: 1.25rem; }
  main.login { max-width: 30rem; }
  h1 { font-size: 2rem; margin-block: 0 .5rem; }
  h2 { font-size: 1.25rem; margin-block: 2rem .5rem; }
  p, small { color: #b7c5d6; line-height: 1.5; }
  a { color: #83dcca; }
  label { display: inline-grid; gap: .3rem; margin: 0 .65rem .7rem 0; font-size: .9rem; }
  input, button, select, textarea { font: inherit; padding: .55rem .65rem; color: inherit; background: #182434; border: 1px solid #586981; border-radius: .35rem; }
  textarea { display: block; box-sizing: border-box; width: 100%; min-height: 5rem; margin-bottom: .55rem; }
  button { cursor: pointer; }
  button[type=submit] { background: #83dcca; color: #101722; border-color: #83dcca; font-weight: 600; }
  button:disabled { opacity: .5; cursor: default; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr)); gap: .6rem; }
  .card { padding: .7rem; border: 1px solid #435267; border-radius: .5rem; }
  .card strong { display: block; margin-top: .2rem; font-size: 1.25rem; }
  .scroll { overflow-x: auto; }
  table { border-collapse: collapse; min-width: min(32rem, 100%); font-size: .88rem; }
  td, th { border-bottom: 1px solid #435267; padding: .4rem .65rem; text-align: left; }
  th { white-space: nowrap; }
  td { overflow-wrap: anywhere; }
  svg { display: block; width: 100%; height: auto; margin: .6rem 0; }
  svg rect { fill: #83dcca; }
  pre { white-space: pre-wrap; }
`;

function shell(nonce, body, script) {
  return `<!doctype html><html lang="en"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Claude Usage Monitor</title><style nonce="${nonce}">${css}</style>
  </head><body>${body}<script nonce="${nonce}">(${script.toString()})();</script></body></html>`;
}

export function login(nonce) {
  return shell(nonce, `<main class="login">
    <h1>Claude Usage Monitor</h1>
    <form>
      <label>Dashboard password <input name="password" type="password" autocomplete="current-password" required></label>
      <button type="submit">Sign in</button>
    </form>
    <p role="status"></p>
  </main>`, function loginPage() {
    const form = document.querySelector("form");
    const status = document.querySelector("[role=status]");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      try {
        const response = await fetch("/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: form.elements.password.value }),
        });
        if (!response.ok) throw new Error((await response.json()).error);
        location.reload();
      } catch (error) {
        status.textContent = error.message;
      }
    });
  });
}

export function dashboard(nonce) {
  return shell(nonce, `<main>
    <h1>Claude Usage Monitor</h1>
    <p>Estimated costs from observed telemetry. Compare actual charges in Claude's billing settings.</p>
    <button id="refresh">Refresh</button> <button id="logout">Sign out</button>
    <p id="health" role="status"></p>
    <h2>Recent usage across all threads</h2><div class="cards" id="rolling"></div>
    <h2>Investigate by thread and interval</h2>
    <form id="filters">
      <label>Thread name or telemetry session ID <input name="search" maxlength="200"></label>
      <label>Start (UTC) <input name="from" type="datetime-local"></label>
      <label>End (UTC, exclusive) <input name="to" type="datetime-local"></label>
      <button type="submit">Apply</button>
    </form>
    <p id="interval"></p><div class="cards" id="totals"></div>
    <h2>Threads</h2><div class="scroll" id="threads"></div>
    <h2>Hourly history</h2><div id="chart"></div><div class="scroll" id="history"></div>
    <h2>Prompt breakdown</h2><div class="scroll" id="prompts"></div>
    <h2>Models and tokens</h2><div class="scroll" id="models"></div>
    <h2>Tool activity</h2><div class="scroll" id="tools"></div>
    <h2>Event records</h2><div class="scroll" id="events"></div>
    <button id="prev" disabled>Previous</button> <button id="next" disabled>Next</button>
    <h2>Map a conversation title</h2>
    <form id="title">
      <label>Telemetry session ID <input name="session" required></label>
      <label>Conversation title <input name="title" maxlength="500" required></label>
      <label>Claude link (optional) <input name="url" type="url"></label>
      <button type="submit">Save title</button>
      <p role="status"></p>
    </form>
    <h2>Import records</h2>
    <p>Use conversation metadata for matching IDs. Official spend JSON is kept separately for reference.</p>
    <form id="import">
      <label>Import type <select name="kind"><option value="conversation_metadata">Conversation metadata</option>
      <option value="official_spend">Official spend JSON</option></select></label>
      <label>Source (optional) <input name="source" maxlength="500"></label>
      <label for="import-data">JSON records</label><textarea id="import-data" name="data" required></textarea>
      <button type="submit">Import</button>
      <p role="status"></p>
    </form>
    <div class="scroll" id="imports"></div>
    <h2>Email alerts</h2><p id="alert-status"></p>
    <form id="settings" hidden>
      <label>Hourly threshold (USD) <input name="threshold" type="number" min="0.01" max="100000" step="0.01" required></label>
      <button type="submit">Save threshold</button><p role="status"></p>
    </form>
    <div class="scroll" id="alerts"></div>
  </main>`, function dashboardPage() {
    const el = (id) => document.getElementById(id);
    const formatUSD = new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
    const usd = (value) => value == null ? "Unknown" : formatUSD.format(value);
    const time = (value) => value == null ? "No events" : new Date(value).toISOString().replace("T", " ").replace("Z", " UTC");
    const number = (value) => value == null ? "–" : Number(value).toLocaleString("en");
    const thread = (row) => row.title || row.session;
    const tokens = [
      ["Input", (r) => number(r.input)], ["Output", (r) => number(r.output)],
      ["Cache read", (r) => number(r.cache_read)], ["Cache write", (r) => number(r.cache_create)],
    ];
    const cost = ["Estimated cost", (r) => usd(r.cost)];
    let page = 0;
    let filters = new URLSearchParams();
    let sequence = 0;

    function table(id, rows, columns) {
      const container = el(id);
      if (!rows.length) {
        container.textContent = "No matching records.";
        return;
      }
      const output = document.createElement("table");
      const header = output.createTHead().insertRow();
      for (const [name] of columns) {
        const cell = document.createElement("th");
        cell.scope = "col";
        cell.textContent = name;
        header.append(cell);
      }
      const body = output.createTBody();
      for (const row of rows) {
        const line = body.insertRow();
        for (const [, value, href] of columns) {
          const cell = line.insertCell();
          const content = typeof value === "function" ? value(row) : row[value];
          const link = href?.(row);
          if (link) {
            const anchor = document.createElement("a");
            anchor.href = link;
            anchor.textContent = content;
            cell.append(anchor);
          } else {
            cell.textContent = content ?? "–";
          }
        }
      }
      container.replaceChildren(output);
    }

    function cards(id, entries) {
      el(id).replaceChildren(...entries.map(([label, value]) => {
        const card = document.createElement("div");
        card.className = "card";
        const content = document.createElement("strong");
        content.textContent = value;
        card.append(label, content);
        return card;
      }));
    }

    function chart(rows) {
      const ns = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      svg.setAttribute("viewBox", "0 0 900 130");
      svg.setAttribute("aria-label", "Hourly estimated cost. Exact values are in the table below.");
      svg.setAttribute("role", "img");
      const max = Math.max(.01, ...rows.map((row) => row.cost || 0));
      for (const [index, row] of rows.entries()) {
        const bar = document.createElementNS(ns, "rect");
        const barHeight = 130 * (row.cost || 0) / max;
        const step = 900 / rows.length;
        bar.setAttribute("x", index * step);
        bar.setAttribute("y", 130 - barHeight);
        bar.setAttribute("width", Math.max(1, step - 1));
        bar.setAttribute("height", barHeight);
        const title = document.createElementNS(ns, "title");
        title.textContent = row.hour + " UTC · " + usd(row.cost);
        bar.append(title);
        svg.append(bar);
      }
      el("chart").replaceChildren(...(rows.length ? [svg] : []));
    }

    async function post(path, data = {}) {
      const response = await fetch(path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
      });
      if (!response.ok) throw new Error((await response.json()).error);
    }

    async function load() {
      const request = ++sequence;
      try {
        const params = new URLSearchParams(filters);
        params.set("page", page);
        const response = await fetch("/api/summary?" + params);
        if (request !== sequence) return;
        if (response.status === 401) return location.reload();
        const data = await response.json();
        if (request !== sequence) return;
        if (!response.ok) throw new Error(data.error);
        el("health").textContent = "Last received: " + time(data.latest);
        el("interval").textContent = time(data.from) + " to " + time(data.to);
        cards("rolling", [
          ["Last 5 minutes", usd(data.rolling.m5)], ["Last 15 minutes", usd(data.rolling.m15)],
          ["Last 60 minutes", usd(data.rolling.m60)],
        ]);
        cards("totals", [
          ["Estimated cost", usd(data.totals.cost)], ["Requests", number(data.totals.requests)],
          ["Unpriced requests", number(data.totals.unpriced)],
        ]);
        table("threads", data.threads, [
          ["Thread", thread, (r) => r.url], cost, ["Session ID", "session"], ["Requests", "requests"],
          ["Unpriced", "unpriced"], ["Tools", "tools"],
          ["Last event", (r) => (data.now - r.last_seen < 300_000 ? "Recent · " : "") + time(r.last_seen)],
          ...tokens,
        ]);
        chart(data.history);
        table("history", data.history, [["Hour (UTC)", "hour"], cost, ["Requests", "requests"]]);
        table("prompts", data.prompts, [["Thread", thread], ["Prompt ID", "prompt"], cost,
          ["Requests", "requests"], ["Tools", "tools"]]);
        table("models", data.models, [["Model", "model"], cost, ["Requests", "requests"], ...tokens]);
        table("tools", data.tools, [["Thread", thread], ["Tool", "tool"], ["Calls", "calls"], ["Failures", "failures"]]);
        table("events", data.events, [
          ["Time", (r) => time(r.ts)], ["Event", "kind"], ["Thread", thread],
          ["Prompt ID", "prompt"], ["Model", "model"], ["Tool", "tool"], cost,
        ]);
        el("prev").disabled = page === 0;
        el("next").disabled = !data.hasMoreEvents;
        table("imports", data.imports, [
          ["Imported", (r) => time(r.ts)], ["Source", "source"], ["Type", "kind"],
          ["Download", () => "JSON", (r) => "/api/import/" + encodeURIComponent(r.id)],
        ]);
        el("settings").hidden = !data.emailEnabled;
        const threshold = el("settings").elements.threshold;
        if (!threshold.value) threshold.value = data.threshold;
        el("alert-status").textContent = data.emailEnabled
          ? "Daily summary at 08:00 UTC and up to one hourly threshold alert per UTC day."
          : "Email delivery is disabled. Set the optional email bindings to enable alerts.";
        table("alerts", data.alerts, [["Time", (r) => time(r.ts)], ["Status", "status"], ["Details", "detail"]]);
      } catch (error) {
        if (request === sequence) el("health").textContent = error.message;
      }
    }

    function submit(id, action) {
      const form = el(id);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const status = form.querySelector("[role=status]");
        try {
          await action(Object.fromEntries(new FormData(form)));
          status.textContent = "Saved.";
          await load();
        } catch (error) {
          status.textContent = error.message;
        }
      });
    }

    el("filters").addEventListener("submit", (event) => {
      event.preventDefault();
      const input = new FormData(event.currentTarget);
      filters = new URLSearchParams({ q: input.get("search") });
      for (const bound of ["from", "to"]) {
        if (input.get(bound)) filters.set(bound, Date.parse(input.get(bound) + "Z"));
      }
      page = 0;
      load();
    });
    el("refresh").onclick = load;
    el("logout").onclick = async () => {
      try {
        await post("/auth/logout");
        location.reload();
      } catch (error) {
        el("health").textContent = error.message;
      }
    };
    el("prev").onclick = () => { page -= 1; load(); };
    el("next").onclick = () => { page += 1; load(); };
    submit("title", (data) => post("/api/title", data));
    submit("import", async (data) => {
      await post("/api/import", { ...data, data: JSON.parse(data.data) });
      el("import").elements.data.value = "";
    });
    submit("settings", (data) => post("/api/settings", { threshold: Number(data.threshold) }));
    load();
    setInterval(load, 30_000);
  });
}
