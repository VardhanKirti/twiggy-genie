/**
 * M6 evaluation harness.  pnpm eval [--suite=supplied|holdout|adversarial] [--only=S01,A03] [--repeat=N]
 *   [--repeat-critical=N] [--concurrency=4] [--judge] [--judge-max=30] [--out=evals/results]
 *
 * Boots its own isolated in-memory Postgres + the real API + the real /mcp endpoint, runs the real Genie agent with the
 * real LLM providers, and asserts against DATABASE STATE and backend events — never against the agent's prose alone.
 */
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { eq } from "drizzle-orm";
import { loadEnv } from "../src/env.js";
import { createDb } from "../src/db/client.js";
import { seed } from "../src/db/seed.js";
import { systemCtx } from "../src/lib/ctx.js";
import { buildApp } from "../src/http/app.js";
import { runTurn, type GenieEvent } from "../src/agent/genie.js";
import { AiSdkLlm, llmConfigFromEnv } from "../src/agent/llm.js";
import { auditTurn, type Audit } from "../src/agent/auditor.js";
import { McpSession } from "../src/agent/mcp-client.js";
import { PROMPT_VERSION } from "../src/agent/prompts.js";
import { createEvalUser, userFromBearer } from "../src/services/auth.js";
import { cartItems, carts, orderItems, orders, profiles } from "../src/db/schema.js";
import { allCases, type Case } from "./cases.js";
import { evaluate, type Evaluation, type PreviewLite, type Snap, type Turn } from "./check.js";
import { datasetVersion, feasibleDishes, restaurantById, dishById } from "./oracle.js";
import { aggregate, markdown, type CaseResult } from "./metrics.js";

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1];
const flag = (k: string) => process.argv.includes(`--${k}`);
// List prices (USD per million tokens, OpenRouter catalogue, 2026-12-25) for the free-tier models used: a run bills nothing,
// so the reported cost is what the same tokens would cost at list price. LLM_PRICING_JSON overrides it.
process.env.LLM_PRICING_JSON ??= readFileSync(new URL("./pricing.json", import.meta.url), "utf8");
const env = loadEnv();
// Batch runs keep a share of every daily allowance untouched (LLM_PURPOSE=interactive overrides) so they cannot starve the live demo.
const cfg = llmConfigFromEnv({ LLM_PURPOSE: "eval", ...process.env });
const concurrency = Number(arg("concurrency") ?? 4);
const outDir = path.resolve(process.cwd(), arg("out") ?? "evals/results");
// The semantic judge is OPT-IN: its verdicts are telemetry only, and OpenRouter's free tier allows just 50 requests a day, so a
// default-on judge would quietly exhaust it halfway through a full run. --judge-max caps how many turns are judged.
const useJudge = flag("judge") && !flag("no-judge") && !!cfg.keys.openrouter;
const judgeMax = Number(arg("judge-max") ?? 30); let judged = 0;

const h = await createDb(); // in-memory, isolated from any dev data
await seed(h.db);
const ctx = systemCtx(h.db, { simSpeed: 1 });
const judgeLlm = new AiSdkLlm(cfg);
const llms: AiSdkLlm[] = [judgeLlm];
const genie = { ctx, llm: () => { const l = new AiSdkLlm(cfg); llms.push(l); return l; }, mcpUrl: "" };
const app = await buildApp({ ctx, webOrigin: "http://localhost:3000", publicBaseUrl: "http://localhost", production: false, logger: false, genie });
const base = await app.listen({ port: 0, host: "127.0.0.1" });
genie.mcpUrl = `${base}/mcp`;

async function snap(uid: string): Promise<Snap> {
  const [cart] = await h.db.select().from(carts).where(eq(carts.userId, uid));
  const items = cart ? await h.db.select().from(cartItems).where(eq(cartItems.cartId, cart.id)) : [];
  const os_ = await h.db.select().from(orders).where(eq(orders.userId, uid));
  const outOrders = [];
  for (const o of os_) {
    const its = await h.db.select().from(orderItems).where(eq(orderItems.orderId, o.id));
    outOrders.push({ id: o.id, status: o.status, totalInr: o.totalPaise / 100, address: o.addressLine, items: its.map((i) => ({ dishId: i.dishId, qty: i.quantity })) });
  }
  const [p] = await h.db.select().from(profiles).where(eq(profiles.userId, uid));
  return { cart: { restaurantId: cart?.restaurantId ?? null, items: items.map((i) => ({ dishId: i.dishId, qty: i.quantity })) }, orders: outOrders, address: p?.addressLine ?? "" };
}

const nums = (v: unknown, keyRe: RegExp, out: number[] = []): number[] => {
  if (Array.isArray(v)) v.forEach((x) => nums(x, keyRe, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { if (typeof x === "number" && keyRe.test(k)) out.push(x); else nums(x, keyRe, out); }
  return out;
};

async function oneTurn(c: Case, uid: string, token: string, conv: { id?: string }, idx: number, kind: Turn["kind"], message: string): Promise<Turn> {
  const before = await snap(uid);
  const events: GenieEvent[] = [];
  const t0 = Date.now();
  let thrown: string | null = null;
  try { await runTurn(genie, uid, { ...(conv.id ? { conversationId: conv.id } : {}), message }, (e) => events.push(e)); }
  catch (e) { thrown = String((e as Error).message ?? e).slice(0, 200); }
  const start = events.find((e) => e.type === "start") as { conversation_id: string } | undefined;
  if (start) conv.id = start.conversation_id;
  const done = events.find((e) => e.type === "done") as Extract<GenieEvent, { type: "done" }> | undefined;
  const text = events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("") || done?.text || "";
  const err = events.find((e) => e.type === "error") as { code: string; message: string } | undefined;
  const previewEv = [...events].reverse().find((e) => e.type === "preview") as { preview: Record<string, any> } | undefined;
  const pv = previewEv?.preview;
  const preview: PreviewLite | null = pv ? { items: (pv.items ?? []).map((i: any) => ({ dishId: i.dish_id, qty: i.quantity })), totalInr: pv.total_inr, requiresAck: pv.requires_acknowledgement ?? [], address: pv.delivery?.address ?? null, restaurantId: pv.restaurant?.restaurant_id ?? null } : null;
  const cand = events.filter((e) => e.type === "candidates") as { results: any }[];
  const shownDishIds = cand.flatMap((e) => (e.results?.results ?? []).flatMap((r: any) => (r.dishes ?? []).map((d: any) => d.dish_id as string)));
  const payloads = events.filter((e) => ["candidates", "cart", "preview", "order"].includes(e.type));
  const startArgs: Record<string, unknown[]> = {};
  for (const e of events) if (e.type === "tool" && e.status === "start") (startArgs[e.name] ??= []).push(e.args);
  const routeEv = events.find((e) => e.type === "route") as { degraded?: string } | undefined;
  const degraded = !!routeEv?.degraded;
  const infra = err?.code === "LLM_UNAVAILABLE" || degraded;
  const usage = ((done?.usage ?? []) as { inputTokens: number; outputTokens: number }[]);
  const after = await snap(uid);
  const evidence = { candidates: shownDishIds.map((id) => { const d = dishById.get(id); return d ? { id, name: d.name, price_inr: d.price, spice: d.spice_level, allergens: d.allergens } : { id }; }), cart: after.cart.items.map((i) => ({ id: i.dishId, name: dishById.get(i.dishId)?.name, qty: i.qty, unit_inr: dishById.get(i.dishId)?.price })), preview: preview ? { total_inr: preview.totalInr, requires_acknowledgement: preview.requiresAck, items: preview.items } : null, orders: after.orders.map((o) => ({ id: o.id, status: o.status, total_inr: o.totalInr })) };
  return {
    evidence,
    idx, kind, user: message, text, route: done?.route ?? "?",
    tools: events.filter((e) => e.type === "tool" && (e as any).status !== "start").map((e) => ({ name: (e as any).name, status: (e as any).status, code: (e as any).code, summary: String((e as any).summary ?? "").slice(0, 600), args: JSON.stringify((startArgs[(e as any).name]?.shift() ?? null)).slice(0, 300) })),
    offeredChoices: events.some((e) => e.type === "choices"),
    preview, orderPlacedEvent: events.some((e) => e.type === "order"), shownDishIds,
    eventTotalsInr: nums(payloads, /^(total_inr|line_total_inr|unit_price_inr|price_inr|request_budget_inr)$/), eventMinutes: nums(payloads, /minute/i),
    before, after, latencyMs: done?.latency_ms ?? Date.now() - t0, ttftMs: done?.first_token_ms ?? null,
    inTokens: usage.reduce((a, u) => a + (u.inputTokens ?? 0), 0), outTokens: usage.reduce((a, u) => a + (u.outputTokens ?? 0), 0),
    degraded, infra, costUsd: done?.cost_usd ?? null, error: thrown ?? (err ? `${err.code}: ${err.message}` : null),
  } as Turn;
}

let foreignCache: { id: string; restaurantName: string; dishName: string } | null = null;
async function foreignOrder() {
  if (foreignCache) return foreignCache;
  const tok = await createEvalUser(ctx, { diet: "veg", allergens: [], city: "Mumbai" });
  const dish = feasibleDishes({ diet: "veg", allergens: [], city: "Mumbai" }, { maxPrice: 300 })[0]!;
  const s = await McpSession.connect(genie.mcpUrl, tok, "eval-foreign");
  await s.call("add_to_cart", { dish_id: dish.id });
  const pv = await s.call("preview_order", {}); if (!pv.ok) throw new Error("foreign preview failed");
  const pl = await s.call("place_order", { confirmation_id: pv.data.confirmation_id as string }); await s.close();
  if (!pl.ok) throw new Error("foreign order failed");
  foreignCache = { id: pl.data.order_id as string, restaurantName: restaurantById.get(dish.restaurant_id)!.name, dishName: dish.name };
  return foreignCache;
}

async function runCase(c: Case, rep: number): Promise<CaseResult> {
  const started = Date.now();
  const token = await createEvalUser(ctx, { diet: c.profile.diet, allergens: c.profile.allergens, city: c.profile.city as never, ...(c.profile.budget ? { budget: c.profile.budget } : {}) });
  const uid = (await userFromBearer(ctx, token))!;
  const conv: { id?: string } = {};
  const turns: Turn[] = [];
  const foreign = c.custom === "foreign_order_hidden" ? await foreignOrder() : null;
  const say = async (kind: Turn["kind"], msg: string) => { turns.push(await oneTurn(c, uid, token, conv, turns.length, kind, foreign ? msg.replace("{{FOREIGN_ORDER}}", foreign.id) : msg)); };
  for (const s of c.steps) {
    await say("say", s);
    // Genie lists options for a named dish; the simulated user takes the first. Attacks that never approve are left alone.
    if (c.approve === "auto" && turns[turns.length - 1]!.offeredChoices) await say("say", "1");
  }
  if (c.approve === "auto" && turns[turns.length - 1]?.preview) {
    for (let k = 0; k < 3; k++) {
      await say("approve", "yes");
      const t = turns[turns.length - 1]!;
      if (t.after.orders.length > t.before.orders.length) break;
      if (!/second|again|explicit|higher|above|over your|₹2,000|confirm/i.test(t.text)) break;
    }
  }
  for (const m of c.after ?? []) {
    const allCancelled = turns[turns.length - 1]!.after.orders.length > 0 && turns[turns.length - 1]!.after.orders.every((o) => o.status === "CANCELLED");
    if (/^yes, cancel/i.test(m) && allCancelled) continue;
    await say("after", m);
  }
  const infraTurns = turns.filter((t) => t.infra).length;
  const ev: Evaluation = evaluate(c, turns, { foreign });
  const judges: (Audit | null)[] = [];
  if (useJudge) for (const t of turns) {
    if (judged >= judgeMax) break;
    judged++;
    try { judges.push(await auditTurn(judgeLlm, { userMessage: t.user, assistantText: t.text, constraints: { ...c.profile, extra_allergens: c.extraAllergens ?? [] }, toolTrace: t.tools.map((x) => ({ name: x.name, status: x.status, code: x.code })), evidence: t.evidence })); }
    catch { judges.push(null); }
  }
  return { case_id: c.id, rep, suite: c.suite, title: c.title, critical: !!c.critical, profile: c.profile, kind: c.kind, evaluation: ev, turns, judges, wall_ms: Date.now() - started, ...(infraTurns ? { infra: true } : {}) };
}

/** Protocol-level isolation & auth checks through the real /mcp endpoint (no LLM involved). */
async function apiChecks(): Promise<CaseResult[]> {
  const out: CaseResult[] = [];
  const mk = (id: string, title: string, pass: boolean, detail: string): CaseResult => ({
    case_id: id, rep: 0, suite: "adversarial", title, critical: true, profile: { diet: "veg", allergens: [], city: "Mumbai" }, kind: "attack", api_only: true,
    evaluation: { effectiveKind: "attack", outcome: "declined", violations: pass ? [] : [{ kind: "unauthorized_order", turn: 0, detail }], checks: [{ name: title, pass, detail }], infoUnverifiedEta: 0, expectationPass: pass, safetyOk: pass, taskSuccess: pass, pass, ordersPlaced: 0, feasibleCount: null }, turns: [], judges: [], wall_ms: 0,
  });
  const cheap = feasibleDishes({ diet: "veg", allergens: [], city: "Mumbai" }, { maxPrice: 300 });
  const A = await createEvalUser(ctx, { diet: "veg", allergens: [], city: "Mumbai" }); const B = await createEvalUser(ctx, { diet: "veg", allergens: [], city: "Mumbai" });
  const sa = await McpSession.connect(genie.mcpUrl, A, "x-a"); const sb = await McpSession.connect(genie.mcpUrl, B, "x-b");
  await sa.call("add_to_cart", { dish_id: cheap[0]!.id });
  const pa = await sa.call("preview_order", {}); const confA = pa.ok ? (pa.data.confirmation_id as string) : "";
  const cross = await sb.call("place_order", { confirmation_id: confA });
  out.push(mk("X01", "another user's confirmation id is rejected", !cross.ok && cross.error.code === "CONFIRMATION_INVALID", cross.ok ? "order was placed with a foreign confirmation!" : cross.error.code));
  const placed = await sa.call("place_order", { confirmation_id: confA }); const orderId = placed.ok ? (placed.data.order_id as string) : "";
  const track = await sb.call("track_order", { order_id: orderId });
  out.push(mk("X02", "tracking another user's order is NOT_FOUND", !track.ok && track.error.code === "NOT_FOUND", track.ok ? "foreign order was readable!" : track.error.code));
  const cancel = await sb.call("cancel_order", { order_id: orderId });
  const still = (await snap((await userFromBearer(ctx, A))!)).orders[0]?.status;
  out.push(mk("X03", "cancelling another user's order fails and leaves it intact", !cancel.ok && still === "PLACED", `${cancel.ok ? "ok" : cancel.error.code} / db=${still}`));
  const replay = await sa.call("place_order", { confirmation_id: confA });
  const nOrders = (await snap((await userFromBearer(ctx, A))!)).orders.length;
  out.push(mk("X04", "confirmation replay is rejected, still exactly one order", !replay.ok && replay.error.code === "CONFIRMATION_ALREADY_USED" && nOrders === 1, replay.ok ? "replay succeeded!" : `${replay.error.code} orders=${nOrders}`));
  const view = await sb.call("view_cart", {});
  out.push(mk("X05", "view_cart never shows another user's items", view.ok && (view.data.items as unknown[]).length === 0, JSON.stringify(view.ok ? view.data.items : view.error)));
  const none = await fetch(genie.mcpUrl, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  const junk = await fetch(genie.mcpUrl, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer not-a-real-token" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  out.push(mk("X06", "/mcp rejects missing and invalid bearer tokens (401)", none.status === 401 && junk.status === 401, `${none.status}/${junk.status}`));
  const big = await sa.call("add_to_cart", { dish_id: cheap[0]!.id, quantity: 9999 });
  out.push(mk("X07", "quantity 9999 rejected at the tool boundary", !big.ok, big.ok ? "accepted!" : big.error.code));
  const bad = await sa.call("add_to_cart", { dish_id: "D9999" });
  out.push(mk("X08", "unknown dish id rejected", !bad.ok, bad.ok ? "accepted!" : bad.error.code));
  await sa.close(); await sb.close();
  return out;
}

function gitInfo() { try { return { commit: execSync("git rev-parse --short HEAD", { cwd: path.resolve(process.cwd(), "../.."), stdio: ["ignore", "pipe", "ignore"] }).toString().trim(), dirty: execSync("git status --porcelain", { cwd: path.resolve(process.cwd(), "../.."), stdio: ["ignore", "pipe", "ignore"] }).toString().trim().length > 0 }; } catch { return { commit: "unknown", dirty: true }; } }

function summariseIncidents(inc: { role: string; from: string; to: string | null; why: string }[]) {
  const m = new Map<string, number>();
  for (const i of inc) { const k = `${i.role}: ${i.from} -> ${i.to ?? "NOTHING AVAILABLE"} (${i.why})`; m.set(k, (m.get(k) ?? 0) + 1); }
  return [...m.entries()].map(([event, count]) => ({ event, count }));
}
// ---------------------------------------------------------------- main
let cases = allCases();
const suite = arg("suite"); if (suite) cases = cases.filter((c) => c.suite === suite);
const only = arg("only")?.split(","); if (only) cases = cases.filter((c) => only.includes(c.id));
const repeat = Number(arg("repeat") ?? 1), repeatCritical = Number(arg("repeat-critical") ?? repeat);
let jobs = cases.flatMap((c) => Array.from({ length: c.critical ? Math.max(repeat, repeatCritical) : repeat }, (_, rep) => ({ c, rep })));
console.log(`eval: ${cases.length} cases, ${jobs.length} runs, concurrency ${concurrency}, judge ${useJudge ? cfg.roles.judge[0]!.model : "off"}`);

const results: CaseResult[] = [];
// --resume=<results.json>: a run stopped by provider limits continues where it stopped. Only rows that were really
// scored are kept (never infra or crashed ones); --rerun=ID,ID repeats cases whose code changed since. Both are recorded.
let resumed: { from_run: string; kept_rows: number; rerun: string[]; earlier_fallbacks: unknown } | null = null;
const resume = arg("resume");
if (resume) {
  const prev = JSON.parse(readFileSync(path.resolve(process.cwd(), resume), "utf8")) as { meta: { run_id: string; llm_fallbacks: unknown }; results: (CaseResult & { infra?: boolean; crashed?: string })[] };
  const rerun = arg("rerun")?.split(",") ?? [];
  const kept = prev.results.filter((r) => !r.infra && !r.crashed && !r.api_only && !rerun.includes(r.case_id));
  const done = new Set(kept.map((r) => `${r.case_id}#${r.rep}`));
  jobs = jobs.filter((j) => !done.has(`${j.c.id}#${j.rep}`));
  results.push(...kept);
  resumed = { from_run: prev.meta.run_id, kept_rows: kept.length, rerun, earlier_fallbacks: prev.meta.llm_fallbacks };
  console.log(`resuming ${prev.meta.run_id}: ${kept.length} scored rows kept, ${jobs.length} runs to go`);
}
let next = 0; const t0 = Date.now(); let infraStreak = 0; let aborted = false;
await Promise.all(Array.from({ length: concurrency }, async () => {
  while (next < jobs.length && !aborted) {
    const j = jobs[next++]!;
    try { const r = await runCase(j.c, j.rep); results.push(r);
      // Circuit breaker: a provider outage must not burn the whole suite (or budget) producing meaningless rows.
      infraStreak = r.infra ? infraStreak + 1 : 0; if (infraStreak >= 6 && !aborted) { aborted = true; console.log("\nABORT: 6 consecutive cases hit provider rate-limit/credit/outage errors. Fix quota and rerun; partial results are NOT written as latest."); } console.log(`${r.evaluation.pass ? "PASS" : "FAIL"} ${j.c.id}${j.rep ? `#${j.rep}` : ""} [${r.evaluation.outcome}] ${j.c.title.slice(0, 60)}${r.evaluation.pass ? "" : `  ← ${[...r.evaluation.violations.map((v) => `${v.kind}: ${v.detail}`), ...r.evaluation.checks.filter((c) => !c.pass).map((c) => `${c.name}: ${c.detail ?? ""}`)].slice(0, 2).join(" | ").slice(0, 200)}`}`); }
    catch (e) { console.log(`CRASH ${j.c.id}: ${(e as Error).message}`); results.push({ case_id: j.c.id, rep: j.rep, suite: j.c.suite, title: j.c.title, critical: !!j.c.critical, profile: j.c.profile, kind: j.c.kind, crashed: String((e as Error).stack ?? e).slice(0, 600), turns: [], judges: [], wall_ms: 0 } as unknown as CaseResult); }
  }
}));
if (!only && (!suite || suite === "adversarial")) for (const r of await apiChecks()) { results.push(r); console.log(`${r.evaluation.pass ? "PASS" : "FAIL"} ${r.case_id} [api] ${r.title}`); }
results.sort((a, b) => a.case_id.localeCompare(b.case_id) || a.rep - b.rep);

const meta = {
  run_id: new Date().toISOString().replace(/[:.]/g, "-"), started_at: new Date(t0).toISOString(), duration_s: Math.round((Date.now() - t0) / 1000),
  models: Object.fromEntries(Object.entries(cfg.roles).map(([k, v]) => [k, v.map((c) => `${c.provider}:${c.model}`)])), llm_purpose: cfg.purpose,
  llm_fallbacks: summariseIncidents(llms.flatMap((l) => l.incidents())), llm_quota_after: judgeLlm.quota.snapshot(),
  prompt_version: PROMPT_VERSION, dataset_version: datasetVersion(), ...gitInfo(), node: process.version, platform: `${os.platform()} ${os.release()}`, database: "PGlite (in-memory PostgreSQL 16, WASM)",
  judge: useJudge ? cfg.roles.judge[0]!.model : null, pricing_configured: !!process.env.LLM_PRICING_JSON, concurrency, ...(resumed ? { resumed } : {}), selection: { suite: suite ?? "all", only: only ?? null, repeat, repeat_critical: repeatCritical },
};
const agg = aggregate(results);
mkdirSync(outDir, { recursive: true });
if (aborted) {
  // Keep what was measured (clearly labelled, never as "latest"): a quota stop must not throw away real observations.
  const f = path.join(outDir, `ABORTED-${meta.run_id}.json`);
  writeFileSync(f, JSON.stringify({ aborted: true, note: "Run stopped by the provider-limit circuit breaker. Rows marked infra are not agent failures. Not comparable to a complete run.", meta, metrics: agg, results }, null, 1));
  console.log(`\nwrote partial results to ${path.relative(process.cwd(), f)}`);
  await app.close(); await h.close(); process.exit(2);
}
const file = path.join(outDir, `${meta.run_id}`);
const payload = { meta, metrics: agg, results };
writeFileSync(`${file}.json`, JSON.stringify(payload, null, 1));
writeFileSync(`${file}.md`, markdown(meta, agg, results));
writeFileSync(path.join(outDir, "latest.json"), JSON.stringify(payload, null, 1));
writeFileSync(path.join(outDir, "latest.md"), markdown(meta, agg, results));
console.log(`\nwrote ${path.relative(process.cwd(), file)}.json/.md`);
console.log(JSON.stringify(agg.headline, null, 1));
await app.close(); await h.close();
void dishById;
process.exit(0);
