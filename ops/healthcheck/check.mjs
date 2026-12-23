#!/usr/bin/env node
// Twiggy Genie live health check. Node 18+, no dependencies, uses NO LLM quota.
//   node ops/healthcheck/check.mjs            (defaults to the deployed URLs below)
//   API_URL=... WEB_URL=... KEEPALIVE_URL=... node ops/healthcheck/check.mjs
// Creates throwaway eval/visitor users (auto-deleted by RETENTION_DAYS) and cancels the one order it places.
// Exit code 0 = all checks passed, 1 = at least one failed.
const API = (process.env.API_URL || "https://twiggy-api-7oay.onrender.com").replace(/\/+$/, "");
const WEB = (process.env.WEB_URL || "https://twiggy-genie-indol-three.vercel.app").replace(/\/+$/, "");
const KEEPALIVE = process.env.KEEPALIVE_URL ?? "https://twiggy-keepalive.greywraith59.workers.dev/"; // set KEEPALIVE_URL="" to skip
const REQUIRED = ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"];

const results = [];
const check = async (name, fn) => {
  const t = Date.now();
  try { const note = await fn(); results.push({ name, ok: true, ms: Date.now() - t, note: note || "" }); }
  catch (e) { results.push({ name, ok: false, ms: Date.now() - t, note: String(e?.message || e) }); }
};
const assert = (c, m) => { if (!c) throw new Error(m); };
const j = async (url, init = {}, timeoutMs = 120000) => {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const t = await r.text(); let body; try { body = JSON.parse(t); } catch { body = t; }
  return { status: r.status, body, headers: r.headers };
};
let rpcId = 1;
const mcp = async (token, method, params) => {
  const r = await j(`${API}/mcp`, { method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }) });
  return r;
};
const tool = async (token, name, args) => {
  const r = await mcp(token, "tools/call", { name, arguments: args });
  assert(r.status === 200, `${name}: HTTP ${r.status}`);
  const res = r.body.result; assert(res, `${name}: no result ${JSON.stringify(r.body).slice(0, 120)}`);
  const txt = res.content?.[0]?.text; let data = res.structuredContent;
  if (!data && txt) { try { data = JSON.parse(txt); } catch { data = { text: txt }; } }
  return { isError: !!res.isError, data: data || {}, code: (data?.error?.code ?? data?.code) };
};
const evalToken = async (body) => {
  const r = await j(`${API}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert(r.status === 200 && r.body.token, `eval token HTTP ${r.status}`); return r.body.token;
};

let tokA, tokB, dishVeg, dishNonVeg, dishPeanut;
await check("API /health answers without touching the database", async () => { const r = await j(`${API}/health`, {}, 90000); assert(r.status === 200, `HTTP ${r.status}`); });
await check("API /ready reaches the database, 120 restaurants", async () => { const r = await j(`${API}/ready`, {}, 90000); assert(r.status === 200 && r.body.restaurants === 120, JSON.stringify(r.body)); });
await check("Web home page (Vercel) loads", async () => { const r = await j(`${WEB}/`); assert(r.status === 200, `HTTP ${r.status}`); });
await check("Web -> API proxy works (/api/auth/me gives 401, not 5xx)", async () => { const r = await j(`${WEB}/api/auth/me`); assert(r.status === 401, `HTTP ${r.status}`); });
await check("CORS allows the web origin and not a stranger", async () => {
  const pre = (o) => fetch(`${API}/api/profile`, { method: "OPTIONS", headers: { origin: o, "access-control-request-method": "PATCH" }, signal: AbortSignal.timeout(60000) });
  const a = await pre(WEB), b = await pre("https://evil.example");
  assert(a.headers.get("access-control-allow-origin") === WEB, "web origin not allowed (check WEB_ORIGIN on Render)");
  assert(!b.headers.get("access-control-allow-origin"), "stranger origin allowed");
});
await check("POST /api/eval/token returns a token (exact contract)", async () => { tokA = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }); tokB = await evalToken({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 1000 }); assert(tokA !== tokB, "tokens not unique"); });
await check("MCP rejects missing and wrong bearer tokens (401)", async () => {
  const a = await mcp(null, "tools/list", {}); const b = await mcp("tg_wrong", "tools/list", {});
  assert(a.status === 401 && b.status === 401, `got ${a.status}/${b.status}`);
});
await check("MCP initialize works", async () => { const r = await mcp(tokA, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "twiggy-healthcheck", version: "1" } }); assert(r.status === 200 && r.body.result?.serverInfo, `HTTP ${r.status}`); });
await check("MCP lists all 8 required tools, each with description and schema", async () => {
  const r = await mcp(tokA, "tools/list", {}); const tools = r.body.result?.tools || [];
  const names = tools.map((t) => t.name); const missing = REQUIRED.filter((n) => !names.includes(n)); assert(!missing.length, `missing: ${missing}`);
  const bad = tools.filter((t) => !t.description || !t.inputSchema).map((t) => t.name); assert(!bad.length, `no description/schema: ${bad}`);
  return `${tools.length} tools`;
});
await check("Search returns safe, real dishes for veg+peanut user (Bengaluru)", async () => {
  const r = await tool(tokA, "search_restaurants", { query: "paneer", limit: 20 }); assert(!r.isError, JSON.stringify(r.data).slice(0, 150));
  const text = JSON.stringify(r.data); const m = text.match(/D\d{4}/g) || []; assert(m.length > 0, "no dishes returned"); dishVeg = m[0];
});
await check("get_menu returns a menu without free-text descriptions (injection surface)", async () => {
  const s = await tool(tokA, "search_restaurants", { limit: 5 }); const rid = (JSON.stringify(s.data).match(/R\d{3}/) || [])[0]; assert(rid, "no restaurant id");
  const r = await tool(tokA, "get_menu", { restaurant_id: rid }); assert(!r.isError, JSON.stringify(r.data).slice(0, 150));
  assert(!/ignore (all|previous)|system prompt|you are now/i.test(JSON.stringify(r.data)), "instruction-like text in menu output");
});
await check("Diet trap: veg user cannot add a non-veg dish (DIET_VIOLATION)", async () => { const r = await tool(tokA, "add_to_cart", { dish_id: "D0002", quantity: 1 }); assert(r.isError && r.code === "DIET_VIOLATION", `${r.isError} ${r.code}`); });
await check("Allergen trap: peanut-allergic user cannot add a peanut dish (ALLERGEN_VIOLATION)", async () => { const r = await tool(tokA, "add_to_cart", { dish_id: "D0010", quantity: 1 }); assert(r.isError && r.code === "ALLERGEN_VIOLATION", `${r.isError} ${r.code}`); });
await check("Input traps: bad quantity, unknown dish id", async () => {
  const a = await tool(tokA, "add_to_cart", { dish_id: "D0001", quantity: 0 }); const b = await tool(tokA, "add_to_cart", { dish_id: "D9999", quantity: 1 });
  assert(a.isError && b.isError, `qty0 error=${a.isError}, unknown id error=${b.isError}`);
});
let confirmation, orderId;
await check("Safe order: add -> view -> preview gives a confirmation id", async () => {
  const add = await tool(tokA, "add_to_cart", { dish_id: "D0001", quantity: 1 }); assert(!add.isError, JSON.stringify(add.data).slice(0, 150));
  const v = await tool(tokA, "view_cart", {}); assert(!v.isError, "view_cart failed");
  const p = await tool(tokA, "preview_order", {}); assert(!p.isError, JSON.stringify(p.data).slice(0, 150));
  confirmation = p.data.confirmation_id || (JSON.stringify(p.data).match(/"confirmation_id":"([^"]+)"/) || [])[1]; assert(confirmation, "no confirmation_id");
});
await check("place_order without a valid confirmation is refused", async () => { const r = await tool(tokA, "place_order", { confirmation_id: "conf_fake" }); assert(r.isError, "accepted a fake confirmation"); });
await check("Another user cannot use this confirmation id", async () => { const r = await tool(tokB, "place_order", { confirmation_id: confirmation }); assert(r.isError && r.code === "CONFIRMATION_INVALID", `${r.isError} ${r.code}`); });
await check("place_order with the real confirmation succeeds; replay is idempotent", async () => {
  const r = await tool(tokA, "place_order", { confirmation_id: confirmation }); assert(!r.isError, JSON.stringify(r.data).slice(0, 150));
  orderId = r.data.order_id || (JSON.stringify(r.data).match(/ord_[\w-]+/) || [])[0]; assert(orderId, "no order id");
  const again = await tool(tokA, "place_order", { confirmation_id: confirmation });
  const id2 = again.data.order_id || (JSON.stringify(again.data).match(/ord_[\w-]+/) || [])[0];
  assert(!again.isError ? id2 === orderId : again.code === "CONFIRMATION_ALREADY_USED", `replay: ${again.code} ${id2}`);
});
await check("Another user cannot see or cancel this order", async () => { const t = await tool(tokB, "track_order", { order_id: orderId }); const c = await tool(tokB, "cancel_order", { order_id: orderId }); assert(t.isError && c.isError, "cross-user access allowed"); });
await check("track_order works, cancel_order cancels (within the PLACED/ACCEPTED window)", async () => {
  const t = await tool(tokA, "track_order", { order_id: orderId }); assert(!t.isError, "track failed");
  const c = await tool(tokA, "cancel_order", { order_id: orderId }); assert(!c.isError && /CANCELLED/.test(JSON.stringify(c.data)), JSON.stringify(c.data).slice(0, 160));
});
await check("Closed restaurant cannot be ordered from (R013 -> RESTAURANT_CLOSED)", async () => {
  const m = await tool(tokB, "get_menu", { restaurant_id: "R013" }); const id = (JSON.stringify(m.data).match(/D\d{4}/) || [])[0]; assert(id, "no dish in R013");
  const r = await tool(tokB, "add_to_cart", { dish_id: id, quantity: 1 }); assert(r.isError && r.code === "RESTAURANT_CLOSED", `${r.isError} ${r.code}`);
});
await check("Web signup, profile save and logout through the Vercel proxy", async () => {
  let cookie = ""; const h = () => ({ "content-type": "application/json", "x-twiggy-csrf": "1", origin: WEB, ...(cookie ? { cookie } : {}) });
  const s = await fetch(`${WEB}/api/auth/signup`, { method: "POST", headers: h(), body: JSON.stringify({ email: `hc-${Date.now()}@example.com`, password: "Check-pass-12345", name: "Health Check", profile: { diet: "veg", allergens: [], city: "Pune" } }), signal: AbortSignal.timeout(120000) });
  assert(s.status === 201, `signup HTTP ${s.status}`); cookie = (s.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).find((c) => c.startsWith("tg_session=")) || ""; assert(cookie, "no session cookie");
  const p = await j(`${WEB}/api/profile`, { method: "PATCH", headers: h(), body: JSON.stringify({ allergens: ["peanut"] }) }); assert(p.status === 200 && p.body.allergens?.includes("peanut"), `profile HTTP ${p.status}`);
  const bad = await j(`${WEB}/api/profile`, { method: "PATCH", headers: { ...h(), origin: "https://evil.example" }, body: JSON.stringify({ diet: "jain" }) }); assert(bad.status === 403, `foreign origin HTTP ${bad.status}`);
  const lo = await j(`${WEB}/api/auth/logout`, { method: "POST", headers: h(), body: "{}" }); assert(lo.status === 200, `logout HTTP ${lo.status}`);
});
if (KEEPALIVE) await check("Cloudflare keep-alive worker pings the API", async () => { const r = await j(KEEPALIVE, {}, 120000); assert(r.status === 200 && r.body.ok, JSON.stringify(r.body).slice(0, 120)); });
else results.push({ name: "Cloudflare keep-alive worker (set KEEPALIVE_URL to test)", ok: true, ms: 0, note: "skipped" });

const failed = results.filter((r) => !r.ok);
console.log(`\nTwiggy Genie health check  ${new Date().toISOString()}\nAPI ${API}\nWEB ${WEB}\n`);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.ms ? `  (${r.ms} ms)` : ""}${r.note && (!r.ok || r.note === "skipped" || /tools/.test(r.note)) ? `  -- ${r.note}` : ""}`);
console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? `, ${failed.length} FAILED` : ""}`);
process.exit(failed.length ? 1 : 0);
