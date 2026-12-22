import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "claude-usage-monitor",
    entrypoint: "./worker.mjs",
    compatibilityDate: "2026-12-22",
    compatibilityFlags: ["nodejs_compat"],
    env: {
      DB: bindings.d1({
        id: "00000000-0000-0000-0000-000000000000",
        name: "claude-usage-monitor",
      }),
      INGEST_TOKEN: bindings.secret(),
      DASHBOARD_PASSWORD: bindings.secret(),
    },
    // Optional: configure the email bindings in the README before enabling this trigger.
    // triggers: [triggers.scheduled({ schedule: "*/5 * * * *" })],
  },
});
