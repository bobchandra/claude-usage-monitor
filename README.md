# Claude Usage Monitor

Find what a named Claude thread cost during a particular interval. This self-hosted dashboard shows estimated USD, request counts, model usage, cache tokens, and tool activity from OpenTelemetry events. Each installation uses its own Cloudflare Worker and D1 database.

## What it covers

| Source | How to connect |
| --- | --- |
| Claude Cowork on Team or Enterprise | Set up OpenTelemetry in Claude organization settings. Eligible cloud and local Cowork sessions can send events. Coverage of chats depends on how Claude runs the session. |
| Claude Code CLI | Set OpenTelemetry environment variables before launching Claude Code. The CLI route is separate from Claude's organization settings. |
| Claude web chat on an individual plan | This project has no direct connector for ordinary web chats. A conversation export can supply names and IDs when telemetry already exists. |

Claude reports an estimated USD cost on eligible API request events. The dashboard adds those estimates and counts unpriced requests separately. Use the native Claude usage and billing pages for subscription allowances and billed charges. Telemetry begins after setup and cannot reconstruct costs for requests that never emitted events.

## 1. Deploy your own copy

You need a Cloudflare account and Node.js 22.18 or later. Clone this repository, open its directory, and install the Cloudflare CLI locally.

```sh
npm install --no-save --package-lock=false cf
npx cf auth login
npx cf d1 create --name claude-usage-monitor
```

1. Copy the D1 database UUID from the output. Replace the all-zero UUID in `cloudflare.config.ts` with it. Keep the database name in the config aligned with the name you created.
2. Create the tables using your new database UUID.

   ```sh
   npx cf d1 migrations apply YOUR_D1_UUID --dir ./migrations
   ```

3. Generate two different random secrets with a password manager or run `openssl rand -hex 32` separately for each. Save them in an ignored file named `monitor-secrets.json`. Protect the file with your OS permissions.

   ```json
   {
     "DASHBOARD_PASSWORD": "REPLACE_WITH_A_RANDOM_SECRET",
     "INGEST_TOKEN": "REPLACE_WITH_A_DIFFERENT_RANDOM_SECRET"
   }
   ```

4. Deploy the Worker.

   ```sh
   npx cf deploy --no-provision --secrets-file monitor-secrets.json
   ```

5. Open your Worker's HTTPS URL. If Cloudflare has not assigned a public address, enable the Worker's `workers.dev` URL or attach a custom domain in its **Domains & Routes** settings. Check that `/health` returns `{"ok":true}`. Sign in with `DASHBOARD_PASSWORD`.

The dashboard password grants access to stored data. The ingestion token only authorizes sending events. Keep both in your own secrets manager and enter them directly into the relevant configuration screens.

[Cloudflare CLI deployment](https://developers.cloudflare.com/cf/projects/) · [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)

## 2. Connect Claude

### Cowork on Team or Enterprise

Use a Claude organization admin account. In **Organization settings → Data and privacy → Monitoring**, choose the Cowork surfaces you use.

| Field | Value |
| --- | --- |
| OTLP endpoint | Your Worker HTTPS base URL, such as `https://monitor.example.com` |
| Protocol | `http/json` |
| OTLP headers | `Authorization=Bearer YOUR_INGEST_TOKEN` |
| Content capture | Off |

Save and start a **new** Cowork session. If you already use an organization telemetry collector, have your administrator fan out sanitized logs to both destinations before changing the existing endpoint. The Worker receives OTLP logs at `POST /v1/logs`.

[Claude Cowork monitoring and collector requirements](https://claude.com/docs/cowork/monitoring)

### Claude Code CLI

Set these values in the shell that launches `claude`. Use the Worker base URL in the endpoint variable. The OTLP exporter appends `/v1/logs`.

```sh
export CLAUDE_CODE_ENABLE_TELEMETRY=1
export OTEL_LOGS_EXPORTER=otlp
export OTEL_EXPORTER_OTLP_PROTOCOL=http/json
export OTEL_EXPORTER_OTLP_ENDPOINT=https://monitor.example.com
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer ${MONITOR_INGEST_TOKEN}"
export OTEL_LOG_USER_PROMPTS=0
export OTEL_LOG_TOOL_DETAILS=0
export OTEL_LOG_TOOL_CONTENT=0
claude
```

Set `MONITOR_INGEST_TOKEN` from your local secret store before running the block. If your shell already defines a logs-specific OTLP endpoint, protocol, or headers, make those settings agree with this destination. For persistent or managed configuration, use the documented Claude Code user or administrator settings.

[Claude Code monitoring and environment variables](https://code.claude.com/docs/en/monitoring-usage)

### Optional setup prompt

You can paste this into Claude or another coding assistant after cloning the repository. It guides deployment. Telemetry is enabled through the settings above.

> Read this repository's README and help me deploy my own Claude Usage Monitor. Ask which Claude surface I use and whether I already have an OpenTelemetry collector. Walk through creating a fresh Cloudflare D1 database, applying its schema, deploying the Worker, and configuring the supported telemetry source. Use placeholders in chat and tell me where to enter secrets privately. Keep content capture off. Help me verify that a fresh session appears and map its telemetry session ID to a conversation title. Leave any existing collector configuration in place unless I approve changing it.

## 3. Find a thread's cost

1. Use a fresh session, note the time, then refresh the dashboard after usage appears. Claude Code exports logs in batches.
2. In **Threads**, copy the telemetry session ID. In **Map a conversation title**, enter the ID, the title, and optionally the Claude conversation URL. The telemetry session ID can differ from the ID in a Claude URL. Verify the mapping by time and activity when the two differ.
3. In **Investigate by thread and interval**, enter the title or session ID and the start and end in UTC. **Estimated cost** is the sum for matching threads inside the selected interval. If a title matches multiple threads, use the exact session ID or inspect the individual **Threads** rows.
4. Check the prompt, model, and tool tables for the same interval. The rolling cards at the top are account-wide and independent of the interval.

To import a batch of titles, select **Conversation metadata** and provide an array of title-only records, for example `[{"uuid":"example-session","name":"Documentation review"}]`. Matching IDs link automatically. If you start with a Claude data export, extract only the identifiers and names locally. The importer does not need conversation transcripts. **Official spend JSON** stores an explicit report for later retrieval and keeps it out of the telemetry estimates.

[Claude data export](https://support.claude.com/en/articles/9450526-export-your-claude-data)

## Optional email alerts

The dashboard and collector work without email. To use the existing Hostinger Mail integration, add `HOSTINGER_API_TOKEN`, `MAILBOX_ID`, and `ALERT_EMAIL` in the Worker's secret bindings. You can declare them with `bindings.secret()` in `cloudflare.config.ts` and add them to your private secrets file before deploying. Import `triggers` from `cf/config` and enable the commented cron line in the config. Enter your hourly threshold in the dashboard. The Worker attempts one previous-day digest between 08:00 and 09:00 UTC and up to one hourly threshold email per UTC day. Delivery status appears in the alert log.

## Data and troubleshooting

- The collector retains session and prompt IDs, timestamps, model and tool names, token counts, and estimated costs. It drops user email fields, prompt and response bodies, tool inputs, and file path fields. A manually added thread title can still be sensitive.
- The database has no automatic retention policy. Manage retention and access for your deployment. Explicit imports are kept until you remove them from D1.
- If `/health` works but events are missing, check the Worker token and protocol, confirm that fresh sessions use the intended telemetry settings, and make sure the Worker has a public HTTPS hostname for cloud Cowork.
- If you see events without costs, inspect the unpriced counter. If a title is missing, add a verified session mapping. The Worker stores the name only after you add it or import a matching ID.

## Development

Run `npm test` on Node.js 22.18 or later. The tests use synthetic data and an in-memory SQLite database. They do not call Claude, Cloudflare, or Hostinger.
