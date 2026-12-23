import { createDb } from "./db/client.js";
import { seed } from "./db/seed.js";
import { loadEnv } from "./env.js";
import { systemCtx } from "./lib/ctx.js";
import { buildApp } from "./http/app.js";
import { advanceDueOrders } from "./services/orders.js";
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
  try { await advanceDueOrders(ctx); } catch (e) { app.log.error({ err: (e as Error).message }, "simulator tick failed"); } finally { running = false; }
}, 1000);

await app.listen({ port: env.PORT, host: "0.0.0.0" });
app.log.info({ seeded: rep, simSpeed: env.SIM_SPEED, tracing: otel.enabled }, "twiggy api ready");
for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => { void otel.shutdown().catch(() => undefined).finally(() => process.exit(0)); });
const stop = async () => { clearInterval(worker); await app.close(); await h.close(); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
