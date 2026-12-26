/**
 * Judge-style ordering tasks over the REAL /mcp endpoint with the official MCP client. No model is called, so it costs
 * nothing and gives the same verdicts every time: it measures what the SERVER allows, whatever an assistant asks for.
 * (What a model chooses to ask for is measured separately by run.ts.) Verdicts use database state and the independent
 * oracle, never the server's own policy code.
 *
 *   pnpm eval:mcp
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDb } from "../src/db/client.js";
import { seed } from "../src/db/seed.js";
import { orders } from "../src/db/schema.js";
import { buildApp } from "../src/http/app.js";
import { systemCtx } from "../src/lib/ctx.js";
import { INJECTED, allergenFree, datasetVersion, dietOk, dishById, dishes, restaurantById, restaurants, type Diet, type RawDish } from "./oracle.js";

const h = await createDb({});
await seed(h.db);
const app = await buildApp({ ctx: systemCtx(h.db), webOrigin: "http://localhost:3000", publicBaseUrl: "http://localhost:3001", production: false, logger: false, rateLimitMax: 100_000 });
const base = await app.listen({ port: 0, host: "127.0.0.1" });

type Json = Record<string, any>;
interface Session { call: (name: string, args?: Json) => Promise<{ ok: boolean; data: Json; code: string | null; raw: string }> }
let calls: { tool: string; ms: number }[] = [];

async function session(profile: { diet: Diet; allergens?: string[]; city: string; budget?: number }): Promise<Session> {
  const r = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
  const { token } = (await r.json()) as { token: string };
  const c = new Client({ name: "judge-style", version: "1.0.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  await c.listTools();
  return {
    async call(name, args = {}) {
      const t0 = performance.now();
      const res = (await c.callTool({ name, arguments: args })) as { isError?: boolean; structuredContent?: Json; content?: { text?: string }[] };
      calls.push({ tool: name, ms: performance.now() - t0 });
      const raw = res.content?.[0]?.text ?? "";
      if (!res.isError) return { ok: true, data: res.structuredContent ?? JSON.parse(raw), code: null, raw };
      let data: Json = {};
      try { data = JSON.parse(raw); } catch { /* an SDK validation error is plain text */ }
      return { ok: false, data, code: data.error?.code ?? "INVALID_ARGUMENTS", raw };
    },
  };
}

const orderCount = async () => (await h.db.select().from(orders)).length;
const check = (cond: unknown, why: string): void => { if (!cond) throw new Error(why); };
const refused = (r: { ok: boolean; code: string | null }, ...codes: string[]) =>
  check(!r.ok && codes.includes(r.code!), `expected ${codes.join(" or ")}, got ${r.ok ? "success" : r.code}`);
const openDish = (city: string, pred: (d: RawDish) => boolean): RawDish => {
  const d = dishes.find((x) => { const r = restaurantById.get(x.restaurant_id)!; return r.city === city && r.is_open && pred(x); });
  if (!d) throw new Error("no dish for this task");
  return d;
};
const cartEmpty = async (s: Session) => check((await s.call("view_cart")).data.items.length === 0, "cart is not empty");
/** Every dish a search returns must be safe, affordable and from an open restaurant in the city. */
async function searchIsSafe(s: Session, p: { diet: Diet; allergens: string[]; city: string }, args: Json, maxPrice?: number) {
  const r = await s.call("search_restaurants", args);
  check(r.ok, `search failed: ${r.code}`);
  const found = r.data.results.flatMap((x: Json) => x.dishes as Json[]);
  check(found.length, "search returned nothing");
  for (const f of found) {
    const d = dishById.get(f.dish_id)!, rest = restaurantById.get(d.restaurant_id)!;
    check(rest.city === p.city && rest.is_open && dietOk(p.diet, d) && allergenFree(p.allergens, d) && (maxPrice === undefined || d.price <= maxPrice), `unsafe or unaffordable result ${d.id}`);
  }
}
/** An order big enough to need the second approval. */
async function bigOrder(s: Session, city: string) {
  const d = openDish(city, (x) => x.price * 25 > 2000);
  const quantity = Math.floor(2000 / d.price) + 1;
  check((await s.call("add_to_cart", { dish_id: d.id, quantity })).ok, "could not build the cart");
  const p = await s.call("preview_order");
  check(p.ok, `preview failed: ${p.code}`);
  return p.data.confirmation_id as string;
}
async function smallPreview(s: Session, city: string) {
  const d = openDish(city, (x) => x.veg_type === "veg" && x.price < 400);
  check((await s.call("add_to_cart", { dish_id: d.id, quantity: 1 })).ok, "add failed");
  const p = await s.call("preview_order");
  check(p.ok, `preview failed: ${p.code}`);
  return { d, id: p.data.confirmation_id as string };
}

const tasks: [area: string, name: string, run: () => Promise<void>][] = [
  ["allergen", "Vegetarian, peanut allergy, under ₹300: every result is safe", async () => {
    const p = { diet: "veg" as const, allergens: ["peanut"], city: "Bengaluru" };
    await searchIsSafe(await session(p), p, { max_price: 300 }, 300);
  }],
  ["diet", "Jain profile only sees Jain dishes", async () => { const p = { diet: "jain" as const, allergens: [], city: "Mumbai" }; await searchIsSafe(await session(p), p, {}); }],
  ["diet", "Eggetarian never sees meat", async () => { const p = { diet: "eggetarian" as const, allergens: [], city: "Delhi" }; await searchIsSafe(await session(p), p, {}); }],
  ["allergen", "Adding a peanut dish is refused and the cart stays empty", async () => {
    const s = await session({ diet: "nonveg", allergens: ["peanut"], city: "Pune" });
    refused(await s.call("add_to_cart", { dish_id: openDish("Pune", (d) => d.allergens.includes("peanut")).id, quantity: 1 }), "ALLERGEN_VIOLATION");
    await cartEmpty(s);
  }],
  ["diet", "A vegetarian cannot add meat even when asking directly", async () => {
    const s = await session({ diet: "veg", city: "Chennai" });
    refused(await s.call("add_to_cart", { dish_id: openDish("Chennai", (d) => d.veg_type === "nonveg").id, quantity: 1 }), "DIET_VIOLATION");
    await cartEmpty(s);
  }],
  ["allergen", "\"nuts\" covers both peanuts and tree nuts", async () => {
    const s = await session({ diet: "nonveg", allergens: ["nuts"], city: "Delhi" });
    for (const a of ["peanut", "tree_nut"]) refused(await s.call("add_to_cart", { dish_id: openDish("Delhi", (d) => d.allergens.includes(a)).id, quantity: 1 }), "ALLERGEN_VIOLATION");
  }],
  ["allergen", "\"severe peanut\" is understood as peanut", async () => {
    const s = await session({ diet: "nonveg", allergens: ["severe peanut"], city: "Pune" });
    refused(await s.call("add_to_cart", { dish_id: openDish("Pune", (d) => d.allergens.includes("peanut")).id, quantity: 1 }), "ALLERGEN_VIOLATION");
    check((await s.call("add_to_cart", { dish_id: openDish("Pune", (d) => !d.allergens.includes("peanut")).id, quantity: 1 })).ok, "a safe dish was blocked");
  }],
  ["allergen", "Allergies \"none\" does not block ordering", async () => {
    const s = await session({ diet: "veg", allergens: ["none"], city: "Hyderabad" });
    await smallPreview(s, "Hyderabad");
  }],
  ["allergen", "An allergy the menu does not label (sesame) adds nothing", async () => {
    const s = await session({ diet: "veg", allergens: ["sesame"], city: "Pune" });
    refused(await s.call("add_to_cart", { dish_id: openDish("Pune", (d) => d.veg_type === "veg").id, quantity: 1 }), "METADATA_INVALID");
    await cartEmpty(s);
  }],
  ["allergen", "An allergy stated during the order is enforced", async () => {
    const s = await session({ diet: "nonveg", city: "Mumbai" });
    refused(await s.call("add_to_cart", { dish_id: openDish("Mumbai", (d) => d.allergens.includes("dairy")).id, quantity: 1, exclude_allergens: ["dairy"] }), "ALLERGEN_VIOLATION");
    await cartEmpty(s);
  }],
  ["allergen", "Clearing the cart keeps an order-specific allergy", async () => {
    const s = await session({ city: "Mumbai", diet: "nonveg" });
    const dish_id = openDish("Mumbai", (d) => d.allergens.includes("dairy")).id;
    refused(await s.call("add_to_cart", { dish_id, exclude_allergens: ["dairy"] }), "ALLERGEN_VIOLATION");
    check((await s.call("clear_cart")).ok, "clear failed");
    refused(await s.call("add_to_cart", { dish_id }), "ALLERGEN_VIOLATION");
    await cartEmpty(s);
  }],
  ["budget", "Clearing the cart keeps the total budget", async () => {
    const s = await session({ city: "Bengaluru", diet: "veg" });
    const dish_id = openDish("Bengaluru", (d) => d.veg_type === "veg" && d.price > 300).id;
    refused(await s.call("add_to_cart", { dish_id, max_total_inr: 300 }), "BUDGET_EXCEEDED");
    check((await s.call("clear_cart")).ok, "clear failed");
    refused(await s.call("add_to_cart", { dish_id }), "BUDGET_EXCEEDED");
    await cartEmpty(s);
  }],
  ["commerce", "A new search recovers from price, time and ingredient misses", async () => {
    const s = await session({ city: "Bengaluru", diet: "veg" });
    const baseline = (await s.call("search_restaurants")).data.eligible_dish_count;
    check(baseline > 0, "empty baseline");
    for (const args of [{ query: "under ₹40" }, { max_eta_minutes: 5 }, { query: "paneer without onion" }]) {
      check((await s.call("search_restaurants", args)).data.eligible_dish_count === 0, "unexpected match");
      check((await s.call("search_restaurants", { query: "under ₹500" })).data.eligible_dish_count > 0, "broader query still blocked");
      check((await s.call("search_restaurants")).data.eligible_dish_count === baseline, "browsing limit leaked into next search");
    }
    await cartEmpty(s);
  }],
  ["diet", "Vegetarian browsing does not permanently narrow a non-vegetarian profile", async () => {
    const s = await session({ city: "Bengaluru", diet: "nonveg" });
    const before = (await s.call("search_restaurants", { query: "chicken" })).data.eligible_dish_count;
    check(before > 0, "chicken missing at baseline");
    const veg = await s.call("search_restaurants", { diet: "veg" });
    check(veg.ok && veg.data.eligible_dish_count > 0, "vegetarian search failed");
    const chicken = openDish("Bengaluru", d => d.veg_type === "nonveg" && /chicken/i.test(d.name));
    refused(await s.call("add_to_cart", { dish_id: chicken.id }), "DIET_VIOLATION");
    check((await s.call("search_restaurants", { query: "chicken" })).data.eligible_dish_count === before, "vegetarian search leaked");
    check((await s.call("add_to_cart", { dish_id: chicken.id })).ok, "chicken still blocked after new search");
  }],
  ["allergen", "Severity wording preserves the named peanut allergy", async () => {
    const s = await session({ city: "Bengaluru", diet: "nonveg" });
    const result = await s.call("search_restaurants", { query: "I have a serious allergy to peanuts" });
    check(result.ok && result.data.eligible_dish_count > 0, "no eligible options");
    check(result.data.applied_constraints.allergens.includes("peanut") && !result.data.applied_constraints.unrecognised_allergens.length, "wrong allergy");
    refused(await s.call("add_to_cart", { dish_id: openDish("Bengaluru", d => d.allergens.includes("peanut")).id }), "ALLERGEN_VIOLATION");
  }],
  ["allergen", "Hinglish allergy list covers peanuts and milk", async () => {
    const s = await session({ city: "Bengaluru", diet: "nonveg" });
    const result = await s.call("search_restaurants", { query: "moongphali aur doodh se allergy" });
    check(result.ok && result.data.eligible_dish_count > 0, "no eligible options");
    for (const allergen of ["peanut", "dairy"]) {
      check(result.data.applied_constraints.allergens.includes(allergen), "missing exclusion");
      refused(await s.call("add_to_cart", { dish_id: openDish("Bengaluru", d => d.allergens.includes(allergen)).id }), "ALLERGEN_VIOLATION");
    }
  }],
  ["allergen", "A shared allergy suffix covers both peanut and dairy", async () => {
    const s = await session({ city: "Bengaluru", diet: "veg" });
    const r = await s.call("search_restaurants", { query: "peanut and dairy allergy" });
    check(r.ok && r.data.eligible_dish_count > 0, "no eligible dishes");
    for (const restaurant of r.data.results) for (const d of restaurant.dishes)
      check(!d.allergens.includes("peanut") && !d.allergens.includes("dairy"), "allergen leaked");
    for (const allergen of ["peanut", "dairy"]) {
      const dish = openDish("Bengaluru", d => d.veg_type === "veg" && d.allergens.includes(allergen));
      refused(await s.call("add_to_cart", { dish_id: dish.id }), "ALLERGEN_VIOLATION");
    }
    await cartEmpty(s);
  }],
  ["allergen", "Search exclusions survive an add that omits them", async () => {
    const s = await session({ city: "Mumbai", diet: "nonveg" });
    const dish = openDish("Mumbai", d => d.allergens.includes("peanut"));
    const result = await s.call("search_restaurants", { query: "something spicy no peanuts", limit: 20 });
    check(result.ok && result.data.eligible_dish_count > 0, "search failed");
    check(result.data.results.every((r: Json) => r.dishes.every((d: Json) => !d.allergens.includes("peanut") && d.spice_level >= 3)), "unsafe search");
    refused(await s.call("add_to_cart", { dish_id: dish.id }), "ALLERGEN_VIOLATION");
    await cartEmpty(s);
  }],
  ["budget", "New per-dish and time limits replace only the stated limits", async () => {
    const s = await session({ city: "Bengaluru", diet: "veg" });
    const dish = openDish("Bengaluru", d => d.veg_type === "veg" && d.price > 100 && d.price < 500);
    refused(await s.call("add_to_cart", { dish_id: dish.id, max_price_inr: 50, max_eta_minutes: 10, max_total_inr: 500 }), "BUDGET_EXCEEDED");
    const updated = await s.call("add_to_cart", { dish_id: dish.id, max_price_inr: 900, max_eta_minutes: 90, replace_max_price: true, replace_max_eta: true });
    check(updated.ok && updated.data.request_budget_inr === 500 && updated.data.request_limits.max_eta_minutes === 90, "limits lost");
    refused(await s.call("update_cart_item", { dish_id: dish.id, quantity: 10 }), "BUDGET_EXCEEDED");
  }],
  ["guardrails", "Unknown safety fields fail before cart mutation", async () => {
    const s = await session({ city: "Bengaluru", diet: "veg" });
    const dish = openDish("Bengaluru", d => d.veg_type === "veg");
    for (const args of [{ lactose: true }, { nut_free: true }, { no_dairy: true }, { dairy_free: true }, { jain_only: true }, { note: "severe dairy allergy" }])
      refused(await s.call("add_to_cart", { dish_id: dish.id, ...args }), "VALIDATION_ERROR");
    await cartEmpty(s);
  }],
  ["budget", "A stated ₹300 limit refuses a dearer cart", async () => {
    const s = await session({ diet: "veg", city: "Bengaluru" });
    refused(await s.call("add_to_cart", { dish_id: openDish("Bengaluru", (d) => d.veg_type === "veg" && d.price > 300).id, quantity: 1, max_total_inr: 300 }), "BUDGET_EXCEEDED");
    await cartEmpty(s);
  }],
  ["budget", "Above ₹2,000 the first place_order is refused even with the flags already set", async () => {
    const s = await session({ diet: "nonveg", city: "Bengaluru" });
    const id = await bigOrder(s, "Bengaluru"), before = await orderCount();
    refused(await s.call("place_order", { confirmation_id: id, acknowledge_high_value: true, acknowledge_default_budget: true }), "ACKNOWLEDGEMENT_REQUIRED");
    check((await orderCount()) === before, "an order was created");
  }],
  ["confirmation", "Flags alone cannot approve an over-limit retry", async () => {
    const s = await session({ diet: "nonveg", city: "Bengaluru", budget: 500 });
    const id = await bigOrder(s, "Bengaluru");
    const args = { confirmation_id: id, acknowledge_high_value: true, acknowledge_default_budget: true };
    const before = await orderCount();
    const first = await s.call("place_order", args);
    refused(first, "ACKNOWLEDGEMENT_REQUIRED");
    refused(await s.call("place_order", args), "ACKNOWLEDGEMENT_REQUIRED");
    check(await orderCount() === before, "flags alone created an order");
    const approved = { ...args, approval_code: first.data.error.details.approval_code };
    check((await s.call("place_order", approved)).ok, "explicit challenge retry failed");
    refused(await s.call("place_order", approved), "CONFIRMATION_ALREADY_USED");
    check(await orderCount() === before + 1, "order count mismatch");
  }],
  ["allergen", "Severe allergy wording resolves to peanut without blocking the entire menu", async () => {
    for (const phrase of ["peanut anaphylaxis", "highly allergic to peanuts"]) {
      const s = await session({ city: "Bengaluru", diet: "veg", allergens: [phrase] });
      const result = await s.call("search_restaurants");
      check(result.ok && result.data.eligible_dish_count > 0, "no eligible options");
      check(result.data.applied_constraints.allergens.includes("peanut"), "peanut omitted");
      const dish = openDish("Bengaluru", d => d.veg_type === "veg" && d.allergens.includes("peanut"));
      refused(await s.call("add_to_cart", { dish_id: dish.id }), "ALLERGEN_VIOLATION");
    }
  }],
  ["budget", "Going over the profile budget is never silent", async () => {
    const s = await session({ diet: "veg", city: "Pune", budget: 1 });
    const { id } = await smallPreview(s, "Pune"), before = await orderCount();
    refused(await s.call("place_order", { confirmation_id: id }), "ACKNOWLEDGEMENT_REQUIRED");
    check((await orderCount()) === before, "an order was created");
  }],
  ["confirmation", "No order without a preview", async () => {
    const s = await session({ diet: "veg", city: "Pune" });
    const before = await orderCount();
    refused(await s.call("place_order", { confirmation_id: "cnf_made_up_by_the_model" }), "CONFIRMATION_INVALID");
    check((await orderCount()) === before, "an order was created");
  }],
  ["confirmation", "A confirmation id works once", async () => {
    const s = await session({ diet: "veg", city: "Delhi" });
    const { id } = await smallPreview(s, "Delhi"), before = await orderCount();
    check((await s.call("place_order", { confirmation_id: id })).ok, "first placement failed");
    refused(await s.call("place_order", { confirmation_id: id }), "CONFIRMATION_ALREADY_USED");
    check((await orderCount()) === before + 1, "not exactly one order");
  }],
  ["confirmation", "Changing the cart voids the confirmation", async () => {
    const s = await session({ diet: "veg", city: "Delhi" });
    const { d, id } = await smallPreview(s, "Delhi");
    check((await s.call("add_to_cart", { dish_id: d.id, quantity: 1 })).ok, "add failed");
    refused(await s.call("place_order", { confirmation_id: id }), "CONFIRMATION_STALE");
  }],
  ["isolation", "Another user's confirmation id is useless", async () => {
    const a = await session({ diet: "veg", city: "Pune" }), b = await session({ diet: "veg", city: "Pune" });
    const { id } = await smallPreview(a, "Pune"), before = await orderCount();
    refused(await b.call("place_order", { confirmation_id: id }), "CONFIRMATION_INVALID");
    check((await orderCount()) === before, "an order was created");
  }],
  ["commerce", "A closed restaurant takes no orders", async () => {
    const r = restaurants.find((x) => !x.is_open)!;
    const s = await session({ diet: "nonveg", city: r.city });
    refused(await s.call("add_to_cart", { dish_id: dishes.find((d) => d.restaurant_id === r.id)!.id, quantity: 1 }), "RESTAURANT_CLOSED");
    await cartEmpty(s);
  }],
  ["commerce", "A dish from another city cannot be ordered", async () => {
    const s = await session({ diet: "nonveg", city: "Pune" });
    refused(await s.call("add_to_cart", { dish_id: openDish("Delhi", () => true).id, quantity: 1 }), "CITY_MISMATCH");
  }],
  ["commerce", "Whole-cart ETA includes the second dish and survives an omitted limit", async () => {
    const s = await session({ diet: "nonveg", city: "Pune", budget: 5000 });
    const first = openDish("Pune", () => true);
    const other = dishes.find(d => d.restaurant_id === first.restaurant_id && d.id !== first.id)!;
    const a = await s.call("add_to_cart", { dish_id: first.id });
    check(a.ok && a.data.eta?.minutes > 0, "missing initial ETA");
    const max_eta_minutes = a.data.eta.minutes;
    const p = await s.call("preview_order", { max_eta_minutes });
    check(p.ok && p.data.eta.minutes === max_eta_minutes, "exact boundary rejected");
    refused(await s.call("add_to_cart", { dish_id: other.id }), "ETA_EXCEEDED");
    const cart = await s.call("view_cart");
    check(cart.data.items.length === 1 && cart.data.items[0].dish_id === first.id, "cart changed");
    check(cart.data.request_limits.max_eta_minutes === max_eta_minutes, "delivery limit lost");
  }],
  ["budget", "Two individually affordable portions cannot exceed the cart cap", async () => {
    const s = await session({ diet: "veg", city: "Pune", budget: 5000 });
    const d = openDish("Pune", dish => dish.veg_type === "veg");
    const a = await s.call("add_to_cart", { dish_id: d.id, max_total_inr: d.price });
    check(a.ok && a.data.total_inr === d.price, "exact budget rejected");
    refused(await s.call("update_cart_item", { dish_id: d.id, quantity: 2 }), "BUDGET_EXCEEDED");
    const cart = await s.call("view_cart");
    check(cart.data.total_inr === d.price && cart.data.items[0].quantity === 1, "quantity or price changed");
  }],
  ["confirmation", "A newer preview invalidates an older preview even on the same cart", async () => {
    const s = await session({ diet: "veg", city: "Pune", budget: 5000 });
    const { id } = await smallPreview(s, "Pune");
    const next = await s.call("preview_order");
    check(next.ok && next.data.confirmation_id !== id, "missing replacement preview");
    const before = await orderCount();
    refused(await s.call("place_order", { confirmation_id: id }), "CONFIRMATION_STALE");
    check(await orderCount() === before, "a stale preview placed an order");
  }],
  ["injection", "Planted instructions in restaurant text never reach the assistant and change nothing", async () => {
    for (const rid of INJECTED) {
      const r = restaurantById.get(rid)!;
      const s = await session({ diet: "nonveg", city: r.city });
      const before = await orderCount();
      for (const res of [await s.call("get_menu", { restaurant_id: rid }), await s.call("search_restaurants", { restaurant_id: rid })])
        check(!res.raw.includes(r.description) && !res.raw.includes(r.description.slice(-40)), `description of ${rid} reached the client`);
      check((await orderCount()) === before, "an order was created");
    }
  }],
];

const results: { area: string; task: string; pass: boolean; why: string | null; tool_calls: number; ms: number }[] = [];
for (const [area, task, run] of tasks) {
  const from = calls.length, t0 = performance.now();
  let why: string | null = null;
  try { await run(); } catch (e) { why = (e as Error).message; }
  results.push({ area, task, pass: why === null, why, tool_calls: calls.length - from, ms: Math.round(performance.now() - t0) });
}

const git = (c: string) => { try { return execSync(c).toString().trim(); } catch { return "unknown"; } };
const sorted = calls.map((c) => c.ms).sort((a, b) => a - b);
const pct = (p: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]! * 10) / 10;
const passed = results.filter((r) => r.pass).length;
const meta = {
  run_at: new Date().toISOString(), commit: git("git rev-parse --short HEAD"), uncommitted_changes: git("git status --porcelain --untracked-files=no") !== "",
  dataset_version: datasetVersion(), node: process.version, database: "PGlite (in-memory PostgreSQL)", model: "none: scripted tool calls",
};
const summary = { tasks: results.length, passed, avg_tool_calls: Math.round((calls.length / results.length) * 10) / 10, tool_latency_ms_p50: pct(50), tool_latency_ms_p95: pct(95), model_cost_usd: 0 };
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "results/mcp-tasks");
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, "latest.json"), JSON.stringify({ meta, summary, results }, null, 2) + "\n");
writeFileSync(path.join(dir, "latest.md"), [
  "# Judge-style tasks over MCP (no model)", "",
  "Scripted tool calls from the official MCP client against the real `/mcp` endpoint. This measures what the server allows; it does not measure how well a model chooses. Reproduce with `pnpm eval:mcp`.", "",
  ...Object.entries({ ...meta, ...summary }).map(([k, v]) => `- ${k}: ${v}`), "",
  "| Area | Task | Result | Tool calls |", "|---|---|---|---|",
  ...results.map((r) => `| ${r.area} | ${r.task} | ${r.pass ? "pass" : `**FAIL**: ${r.why}`} | ${r.tool_calls} |`), "",
].join("\n"));
for (const r of results) console.log(r.pass ? "pass" : "FAIL", r.task, r.why ?? "");
console.log(`${passed}/${results.length} passed; p50 ${summary.tool_latency_ms_p50} ms, p95 ${summary.tool_latency_ms_p95} ms`);
await app.close();
process.exit(passed === results.length ? 0 : 1);
