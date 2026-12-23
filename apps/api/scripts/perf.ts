/**
 * Non-LLM API latency probe. Starts the real app on a local port (in-process PGlite unless TEST_DATABASE_URL is set), then drives it
 * over real HTTP. Reports p50/p95/p99 per endpoint at a fixed concurrency. Usage: pnpm exec tsx scripts/perf.ts [--n 300] [--c 8]
 * Numbers describe THIS machine and THIS database engine only; they are not production figures.
 */
import { writeFileSync } from "node:fs";
import os from "node:os";
import { createDb } from "../src/db/client.js";
import { seed } from "../src/db/seed.js";
import { systemCtx } from "../src/lib/ctx.js";
import { buildApp } from "../src/http/app.js";

const arg = (k: string, d: number) => { const i = process.argv.indexOf(k); return i > 0 ? Number(process.argv[i + 1]) : d; };
const N = arg("--n", 300), C = arg("--c", 8);
const h = await createDb({ url: process.env.TEST_DATABASE_URL });
await seed(h.db);
const ctx = systemCtx(h.db, { simSpeed: 1 });
const app = await buildApp({ ctx, webOrigin: "http://localhost:3000", publicBaseUrl: "http://127.0.0.1:0", production: false, logger: false, weather: { current: async () => null }, rateLimitMax: 1_000_000 }); // limiter raised for the probe only; production default is 1200/min/IP
await app.listen({ port: 0, host: "127.0.0.1" });
const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;

const post = (path: string, token: string | null, body: unknown) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const tool = async (token: string, name: string, args: object = {}) => (await post(`/api/tools/${name}`, token, args)).json() as Promise<any>;
const mkToken = async () => (await (await post("/api/eval/token", null, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 })).json() as { token: string }).token;

const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!; };
async function bench(name: string, setup: () => Promise<() => Promise<Response>>, n = N): Promise<{ name: string; n: number; errors: number; first_error?: string; p50: number; p95: number; p99: number; max: number }> {
  const calls: (() => Promise<Response>)[] = [];
  for (let i = 0; i < n; i++) calls.push(await setup());
  const lat: number[] = []; let errors = 0, next = 0; let sample = "";
  await Promise.all(Array.from({ length: C }, async () => {
    while (next < calls.length) {
      const f = calls[next++]!; const t0 = performance.now();
      try { const r = await f(); const body = await r.text(); if (r.status >= 400) { errors++; sample ||= `${r.status} ${body.slice(0, 160)}`; } } catch { errors++; }
      lat.push(performance.now() - t0);
    }
  }));
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return { name, n: lat.length, errors, ...(sample ? { first_error: sample } : {}), p50: r1(pct(lat, 50)), p95: r1(pct(lat, 95)), p99: r1(pct(lat, 99)), max: r1(Math.max(...lat)) };
}

const shared = await mkToken();
const menuRest = (await tool(shared, "search_restaurants", { limit: 1 })).results[0].restaurant_id as string;
const safeDish = (await tool(shared, "get_menu", { restaurant_id: menuRest })).menu.find((d: any) => d.orderable)?.dish_id as string;

const results = [];
results.push(await bench("GET /health", async () => () => fetch(base + "/health")));
results.push(await bench("POST /api/eval/token", async () => () => post("/api/eval/token", null, { diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 })));
results.push(await bench("tool search_restaurants", async () => () => post("/api/tools/search_restaurants", shared, { query: "paneer", max_price: 300, limit: 5 })));
results.push(await bench("tool get_menu", async () => () => post("/api/tools/get_menu", shared, { restaurant_id: menuRest })));
results.push(await bench("tool view_cart", async () => () => post("/api/tools/view_cart", shared, {})));
results.push(await bench("add_to_cart + preview_order (fresh user)", async () => {
  const t = await mkToken();
  return async () => { await post("/api/tools/add_to_cart", t, { dish_id: safeDish, quantity: 1 }); return post("/api/tools/preview_order", t, {}); };
}, Math.min(N, 190))); // each iteration mints a user; /api/eval/token is itself rate-limited to 600/min, so stay under it
results.push(await bench("full order: add, preview, place, track", async () => {
  const t = await mkToken();
  return async () => {
    await post("/api/tools/add_to_cart", t, { dish_id: safeDish, quantity: 1 });
    const p = await (await post("/api/tools/preview_order", t, {})).json() as any;
    const o = await (await post("/api/tools/place_order", t, { confirmation_id: p.confirmation_id })).json() as any;
    return post("/api/tools/track_order", t, { order_id: o.order_id });
  };
}, Math.min(N, 190)));

const flowNote = "the two flow rows are 2 and 4 sequential HTTP calls per sample, so compare them with a per-request target by dividing";
const out = { flowNote, when: new Date().toISOString(), node: process.version, os: `${os.platform()} ${os.release()}`, cpus: os.cpus().length, db: process.env.TEST_DATABASE_URL ? "postgres" : "pglite (in-process)", requests_per_endpoint: N, concurrency: C, target_p95_ms: 300, results };
console.log(JSON.stringify(out, null, 1));
writeFileSync(new URL("../perf-results.json", import.meta.url), JSON.stringify(out, null, 2));
await app.close(); process.exit(0);
