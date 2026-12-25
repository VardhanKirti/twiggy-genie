import { createDb } from "./db/client.js";
import { seed } from "./db/seed.js";
import { loadEnv } from "./env.js";
import { systemCtx } from "./lib/ctx.js";
import { buildApp } from "./http/app.js";
import { simulatorTick } from "./services/orders.js";
import { purgeExpiredVisitorData } from "./services/retention.js";
import { AiSdkLlm, llmConfigFromEnv } from "./agent/llm.js";
import { initTelemetry } from "./lib/telemetry.js";

const env = loadEnv();
const otel = await initTelemetry(); // no-op unless OTEL_EXPORTER_OTLP_ENDPOINT is set
const h = await createDb({ url: env.DATABASE_URL, dataDir: env.DATABASE_URL ? undefined : env.PGLITE_DIR });
const rep = await seed(h.db); // idempotent; guarantees the catalogue exists
const ctx = systemCtx(h.db, { simSpeed: env.SIM_SPEED, confirmationTtlSeconds: env.CONFIRMATION_TTL_SECONDS });
const llmCfg = llmConfigFromEnv();
const genie = { ctx, withConversationLock: h.withConversationLock, llm: () => new AiSdkLlm(llmCfg), mcpUrl: process.env.AGENT_MCP_URL ?? `http://127.0.0.1:${env.PORT}/mcp` };
const app = await buildApp({ ctx, webOrigin: env.WEB_ORIGIN, allowedOrigins: env.ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean), publicBaseUrl: env.PUBLIC_BASE_URL, production: env.NODE_ENV === "production", genie });

// Durable simulator worker: state lives in the DB, so a restart simply resumes (overdue steps are caught up).
let running = false;
const worker = setInterval(async () => {
  if (running) return; running = true;
  try { await simulatorTick(ctx); } catch (e) { app.log.error({ err: (e as Error).message }, "simulator tick failed"); } finally { running = false; }
}, 1000);

// Public-demo retention: once at boot, then daily. Rolling by account age, so nothing fresh is ever removed.
let retention: NodeJS.Timeout | undefined;
if (env.RETENTION_DAYS > 0) {
  const purge = async () => {
    try { const r = await purgeExpiredVisitorData(ctx, env.RETENTION_DAYS); if (r.users || r.audit_events) app.log.info({ ...r, days: env.RETENTION_DAYS }, "retention purge"); }
    catch (e) { app.log.error({ err: (e as Error).message }, "retention purge failed"); }
  };
  void purge();
  retention = setInterval(purge, 24 * 3600 * 1000);
}

await app.listen({ port: env.PORT, host: "0.0.0.0" });
// A warning, not a crash: OAuth sign-in needs real public addresses, everything else works without them.
if (env.NODE_ENV === "production")
  for (const k of ["PUBLIC_BASE_URL", "WEB_ORIGIN"] as const)
    if (!env[k].startsWith("https://")) app.log.warn({ [k]: env[k] }, `${k} is not a public https address: OAuth sign-in from assistants will fail`);
app.log.info({ seeded: rep, simSpeed: env.SIM_SPEED, tracing: otel.enabled }, "twiggy api ready");
for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => { void otel.shutdown().catch(() => undefined).finally(() => process.exit(0)); });
const stop = async () => { clearInterval(worker); if (retention) clearInterval(retention); await app.close(); await h.close(); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
