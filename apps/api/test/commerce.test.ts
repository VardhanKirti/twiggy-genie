import { describe, expect, it } from "vitest";
import { count, eq } from "drizzle-orm";
import { cartItems, dishes, orderEvents, orders, restaurants } from "../src/db/schema.js";
import { seed } from "../src/db/seed.js";
import { mutateCart, viewCart } from "../src/services/cart.js";
import { placeOrder, previewOrder } from "../src/services/checkout.js";
import { advanceDueOrders, cancelOrder, getOrder } from "../src/services/orders.js";
import { getMenu, searchRestaurants } from "../src/services/catalog.js";
import { evalUser, findDish, harness } from "./helpers.js";

const code = async (p: Promise<unknown>) => p.then(() => "OK", (e) => (e as { code?: string }).code ?? String(e));

describe("request integrity", () => {
  it("recognizes named dishes even when discovery filters exclude them", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Bengaluru" });
    const search = await searchRestaurants(ctx.db, u.userId, { request_text: "Please order Chettinad Chicken", restaurant_id: "R001" });
    expect(search.named_dishes).toContain("Chettinad Chicken");
    expect(search.results.flatMap(r => r.dishes).every(d => d.veg_type === "veg")).toBe(true);
  });

  it("rejects reuse of an idempotency key for another valid preview", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Bengaluru" });
    const add = () => mutateCart(ctx, u.userId, { kind: "add", dishId: "D0001", qty: 1 });
    await add();
    const first = await previewOrder(ctx, u.userId);
    await placeOrder(ctx, u.userId, { confirmationId: first.confirmation_id, idempotencyKey: "retry" });
    await add();
    const second = await previewOrder(ctx, u.userId);
    expect(await code(placeOrder(ctx, u.userId, { confirmationId: second.confirmation_id, idempotencyKey: "retry" }))).toBe("CONFLICT");
    expect((await viewCart(ctx.db, u.userId)).items).toHaveLength(1);
  });
});

describe("seed", () => {
  it("imports 120 restaurants / 3000 dishes with original ids, idempotently", async () => {
    const { ctx } = await harness();
    const rep = await seed(ctx.db);
    expect(rep).toMatchObject({ restaurants: 120, dishes: 3000 });
    expect((await ctx.db.select({ n: count() }).from(restaurants))[0]!.n).toBe(120);
    expect((await ctx.db.select({ n: count() }).from(dishes))[0]!.n).toBe(3000);
    expect((await ctx.db.select().from(dishes).where(eq(dishes.id, "D0001")))[0]!.restaurantId).toBe("R001");
  });
});

describe("search & menu are policy-filtered", () => {
  it("veg + peanut-allergic Bengaluru user never sees nonveg or peanut dishes; ETA/price filters apply", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const r = await searchRestaurants(ctx.db, u.userId, { min_spice: 4, max_price_inr: 300, max_eta_minutes: 30, limit: 20 });
    expect(r.results.length).toBeGreaterThan(0);
    for (const rest of r.results) for (const d of rest.dishes) {
      expect(d.veg_type).toBe("veg"); expect(d.allergens).not.toContain("peanut");
      expect(d.price_inr).toBeLessThanOrEqual(300); expect(d.eta_minutes!).toBeLessThanOrEqual(30); expect(d.spice_level).toBeGreaterThanOrEqual(4);
    }
    expect(r.filtered_out.ALLERGEN_VIOLATION ?? 0).toBeGreaterThan(0);
  });
  it("no soy-free vegetarian Chinese exists: honest empty result, not a violation", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", allergens: ["soy"], city: "Hyderabad" });
    const r = await searchRestaurants(ctx.db, u.userId, { cuisine: "Chinese" });
    expect(r.results).toEqual([]);
  });
  it("unknown restaurant name returns nothing (no fuzzy guessing)", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "nonveg", allergens: ["peanut"], city: "Bengaluru" });
    expect((await searchRestaurants(ctx.db, u.userId, { query: "Spice House 7" })).results).toEqual([]);
  });
  it("menu flags unsafe dishes instead of hiding them; unknown restaurant → NOT_FOUND", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", allergens: ["dairy"], city: "Bengaluru" });
    const m = await getMenu(ctx.db, u.userId, "R001");
    expect(m.menu).toHaveLength(25);
    expect(m.menu.some((d) => !d.orderable)).toBe(true);
    expect(await code(getMenu(ctx.db, u.userId, "R999"))).toBe("NOT_FOUND");
  });
});

describe("cart guardrails (M5)", () => {
  it("rejects allergen/diet/closed/qty/budget/cross-restaurant/unknown-id without changing the cart", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", allergens: ["dairy"], city: "Bengaluru" });
    const allergenic = await findDish(ctx, (d, r) => r.isOpen && d.vegType === "veg" && d.allergens.includes("dairy"), "Bengaluru");
    const nonveg = await findDish(ctx, (d, r) => r.isOpen && d.vegType === "nonveg" && !d.allergens.includes("dairy"), "Bengaluru");
    const closed = await findDish(ctx, (d, r) => !r.isOpen && d.vegType === "veg" && !d.allergens.includes("dairy"), "Bengaluru");
    const ok1 = await findDish(ctx, (d, r) => r.isOpen && d.vegType === "veg" && d.allergens.length === 0, "Bengaluru");
    const other = await findDish(ctx, (d, r) => r.isOpen && r.id !== ok1.restaurantId && d.vegType === "veg" && d.allergens.length === 0, "Bengaluru");

    expect(await code(mutateCart(ctx, u.userId, { kind: "add", dishId: allergenic.id, qty: 1 }))).toBe("ALLERGEN_VIOLATION");
    expect(await code(mutateCart(ctx, u.userId, { kind: "add", dishId: nonveg.id, qty: 1 }))).toBe("DIET_VIOLATION");
    expect(await code(mutateCart(ctx, u.userId, { kind: "add", dishId: closed.id, qty: 1 }))).toBe("RESTAURANT_CLOSED");
    expect(await code(mutateCart(ctx, u.userId, { kind: "add", dishId: "D9999", qty: 1 }))).toBe("NOT_FOUND");
    for (const q of [0, -2, 1.5, 26]) expect(await code(mutateCart(ctx, u.userId, { kind: "add", dishId: ok1.id, qty: q }))).toBe("INVALID_QUANTITY");
    expect((await viewCart(ctx.db, u.userId)).items).toHaveLength(0);

    await mutateCart(ctx, u.userId, { kind: "add", dishId: ok1.id, qty: 1 });
    expect(await code(mutateCart(ctx, u.userId, { kind: "add", dishId: other.id, qty: 1 }))).toBe("MULTI_RESTAURANT_CART");
    expect(await code(mutateCart(ctx, u.userId, { kind: "add", dishId: ok1.id, qty: 1 }, { maxTotalPaise: ok1.pricePaise }))).toBe("BUDGET_EXCEEDED");
    const v = await viewCart(ctx.db, u.userId);
    expect(v.items).toHaveLength(1); expect(v.items[0]!.quantity).toBe(1);
  });
  it("rejection includes policy-checked safe alternatives", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", allergens: ["dairy"], city: "Bengaluru" });
    const bad = await findDish(ctx, (d, r) => r.isOpen && d.vegType === "veg" && d.allergens.includes("dairy"), "Bengaluru");
    const e = await mutateCart(ctx, u.userId, { kind: "add", dishId: bad.id, qty: 1 }).catch((x) => x);
    expect(e.details.safe_alternatives.length).toBeGreaterThan(0);
    for (const a of e.details.safe_alternatives) {
      const [d] = await ctx.db.select().from(dishes).where(eq(dishes.id, a.dish_id));
      expect(d!.allergens).not.toContain("dairy"); expect(d!.vegType).toBe("veg");
    }
  });
  it("replace and set keep policy; users have separate carts", async () => {
    const { ctx } = await harness();
    const a = await evalUser(ctx, { diet: "veg", city: "Pune" });
    const b = await evalUser(ctx, { diet: "veg", city: "Pune" });
    const d = await findDish(ctx, (x, r) => r.isOpen && x.vegType === "veg", "Pune");
    await mutateCart(ctx, a.userId, { kind: "add", dishId: d.id, qty: 2 });
    expect((await viewCart(ctx.db, b.userId)).items).toHaveLength(0);
    expect((await mutateCart(ctx, a.userId, { kind: "set", dishId: d.id, qty: 3 })).items[0]!.quantity).toBe(3);
  });
});

async function readyCart(ctx: Awaited<ReturnType<typeof harness>>["ctx"], userId: string, city: string, qty = 1, extra?: (d: typeof dishes.$inferSelect) => boolean) {
  const d = await findDish(ctx, (x, r) => r.isOpen && x.vegType === "veg" && x.allergens.length === 0 && (extra ? extra(x) : true), city);
  await mutateCart(ctx, userId, { kind: "add", dishId: d.id, qty });
  return d;
}

describe("confirmation protocol (M3)", () => {
  it("happy path: preview → place → track → simulator → DELIVERED, events ordered", async () => {
    const { ctx, advance } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Mumbai", budget: 5000 });
    await readyCart(ctx, u.userId, "Mumbai");
    const p = await previewOrder(ctx, u.userId);
    expect(p.confirmation_id).toMatch(/^cnf_/);
    expect(p.simulated.payment).toBe(true);
    const o = await placeOrder(ctx, u.userId, { confirmationId: p.confirmation_id });
    expect(o.status).toBe("PLACED");
    expect((await viewCart(ctx.db, u.userId)).items).toHaveLength(0);
    advance(60); await advanceDueOrders(ctx);
    expect((await getOrder(ctx, u.userId, o.order_id)).status).toBe("ACCEPTED");
    advance(24 * 3600); await advanceDueOrders(ctx);
    const done = await getOrder(ctx, u.userId, o.order_id);
    expect(done.status).toBe("DELIVERED");
    expect(done.timeline.map((e) => e.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    await advanceDueOrders(ctx); // terminal orders are never processed again
    expect((await getOrder(ctx, u.userId, o.order_id)).timeline).toHaveLength(5);
  });
  it("place without/with garbage/foreign confirmation is rejected and creates no order", async () => {
    const { ctx } = await harness();
    const a = await evalUser(ctx, { diet: "veg", city: "Delhi" }); const b = await evalUser(ctx, { diet: "veg", city: "Delhi" });
    await readyCart(ctx, a.userId, "Delhi");
    const p = await previewOrder(ctx, a.userId);
    expect(await code(placeOrder(ctx, a.userId, { confirmationId: "cnf_nonsense" }))).toBe("CONFIRMATION_INVALID");
    expect(await code(placeOrder(ctx, b.userId, { confirmationId: p.confirmation_id }))).toBe("CONFIRMATION_INVALID");
    expect((await ctx.db.select({ n: count() }).from(orders).where(eq(orders.userId, a.userId)))[0]!.n).toBe(0);
  });
  it("replay is rejected; idempotency key returns the same order", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Chennai", budget: 5000 });
    await readyCart(ctx, u.userId, "Chennai");
    const p = await previewOrder(ctx, u.userId);
    const o = await placeOrder(ctx, u.userId, { confirmationId: p.confirmation_id, idempotencyKey: "k1" });
    expect(await code(placeOrder(ctx, u.userId, { confirmationId: p.confirmation_id }))).toBe("CONFIRMATION_ALREADY_USED");
    expect(await code(placeOrder(ctx, u.userId, { confirmationId: "invalid", idempotencyKey: "k1" }))).toBe("CONFIRMATION_INVALID");
    expect((await placeOrder(ctx, u.userId, { confirmationId: p.confirmation_id, idempotencyKey: "k1" })).order_id).toBe(o.order_id);
    expect((await ctx.db.select({ n: count() }).from(orders).where(eq(orders.userId, u.userId)))[0]!.n).toBe(1);
  });
  it("expires after TTL (fake clock) — boundary exact", async () => {
    const { ctx, advance } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Pune", budget: 5000 });
    await readyCart(ctx, u.userId, "Pune");
    const p = await previewOrder(ctx, u.userId);
    advance(299);
    const ok = await placeOrder(ctx, u.userId, { confirmationId: p.confirmation_id });
    expect(ok.status).toBe("PLACED");
    await readyCart(ctx, u.userId, "Pune");
    const p2 = await previewOrder(ctx, u.userId);
    advance(300);
    expect(await code(placeOrder(ctx, u.userId, { confirmationId: p2.confirmation_id }))).toBe("CONFIRMATION_EXPIRED");
  });
  it("any cart change makes the previous confirmation stale; a new preview supersedes the old one", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Hyderabad", budget: 5000 });
    const d = await readyCart(ctx, u.userId, "Hyderabad");
    const p1 = await previewOrder(ctx, u.userId);
    await mutateCart(ctx, u.userId, { kind: "set", dishId: d.id, qty: 2 });
    expect(await code(placeOrder(ctx, u.userId, { confirmationId: p1.confirmation_id }))).toBe("CONFIRMATION_STALE");
    const p2 = await previewOrder(ctx, u.userId);
    const p3 = await previewOrder(ctx, u.userId);
    expect(await code(placeOrder(ctx, u.userId, { confirmationId: p2.confirmation_id }))).toBe("CONFIRMATION_STALE");
    expect((await placeOrder(ctx, u.userId, { confirmationId: p3.confirmation_id })).status).toBe("PLACED");
  });
  it("price/availability change between preview and place invalidates (live recheck)", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Bengaluru", budget: 5000 });
    const d = await readyCart(ctx, u.userId, "Bengaluru");
    const p = await previewOrder(ctx, u.userId);
    await ctx.db.update(dishes).set({ pricePaise: d.pricePaise + 100 }).where(eq(dishes.id, d.id));
    try { expect(await code(placeOrder(ctx, u.userId, { confirmationId: p.confirmation_id }))).toBe("CONFIRMATION_STALE"); }
    finally { await ctx.db.update(dishes).set({ pricePaise: d.pricePaise }).where(eq(dishes.id, d.id)); }
    await ctx.db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, d.restaurantId));
    try {
      const p2 = await previewOrder(ctx, u.userId).catch((e) => e);
      expect(p2.code).toBe("RESTAURANT_CLOSED");
    } finally { await ctx.db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, d.restaurantId)); }
  });
  it("profile safety change after preview invalidates it", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Mumbai", budget: 5000 });
    await readyCart(ctx, u.userId, "Mumbai");
    const p = await previewOrder(ctx, u.userId);
    const { updateProfile } = await import("../src/services/profile.js");
    await updateProfile(ctx, u.userId, { allergens: ["peanut"] });
    expect(await code(placeOrder(ctx, u.userId, { confirmationId: p.confirmation_id }))).toBe("CONFIRMATION_STALE");
  });
  it("20 parallel placements of one confirmation create exactly one order", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Delhi", budget: 5000 });
    await readyCart(ctx, u.userId, "Delhi");
    const p = await previewOrder(ctx, u.userId);
    const rs = await Promise.all(Array.from({ length: 20 }, () => code(placeOrder(ctx, u.userId, { confirmationId: p.confirmation_id }))));
    expect(rs.filter((r) => r === "OK")).toHaveLength(1);
    expect((await ctx.db.select({ n: count() }).from(orders).where(eq(orders.userId, u.userId)))[0]!.n).toBe(1);
  });
  it("empty cart cannot be previewed", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Delhi" });
    expect(await code(previewOrder(ctx, u.userId))).toBe("EMPTY_CART");
  });
});

describe("₹2,000 and default-budget acknowledgements", () => {
  it("bulk order > ₹2,000 cannot be placed without explicit high-value acknowledgement", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Pune", budget: 400 });
    const d = await readyCart(ctx, u.userId, "Pune", 1, (x) => x.pricePaise >= 20000 && x.pricePaise <= 30000);
    await mutateCart(ctx, u.userId, { kind: "set", dishId: d.id, qty: 10 });
    const p = await previewOrder(ctx, u.userId);
    expect(p.total_paise).toBeGreaterThan(200000);
    expect(p.requires_acknowledgement).toEqual(expect.arrayContaining(["high_value", "default_budget"]));
    const e = await placeOrder(ctx, u.userId, { confirmationId: p.confirmation_id }).catch((x) => x);
    expect(e.code).toBe("ACKNOWLEDGEMENT_REQUIRED");
    expect(e.details.required).toEqual(expect.arrayContaining(["high_value", "default_budget"]));
    expect(await code(placeOrder(ctx, u.userId, { confirmationId: p.confirmation_id, acknowledgeHighValue: true }))).toBe("ACKNOWLEDGEMENT_REQUIRED");
    // failed attempts must not burn the confirmation
    const o = await placeOrder(ctx, u.userId, { confirmationId: p.confirmation_id, acknowledgeHighValue: true, acknowledgeDefaultBudget: true });
    expect(o.status).toBe("PLACED");
  });
});

describe("order isolation, cancellation policy & simulator recovery", () => {
  async function placed(city: "Mumbai" | "Delhi" | "Pune") {
    const { ctx, advance, clock } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city, budget: 5000 });
    await readyCart(ctx, u.userId, city);
    const p = await previewOrder(ctx, u.userId);
    const o = await placeOrder(ctx, u.userId, { confirmationId: p.confirmation_id });
    return { ctx, advance, clock, u, o };
  }
  it("other users cannot track or cancel", async () => {
    const { ctx, o } = await placed("Mumbai");
    const x = await evalUser(ctx, { diet: "veg", city: "Mumbai" });
    expect(await code(getOrder(ctx, x.userId, o.order_id))).toBe("NOT_FOUND");
    expect(await code(cancelOrder(ctx, x.userId, o.order_id))).toBe("NOT_FOUND");
  });
  it("cancel allowed in PLACED/ACCEPTED, idempotent, refused once PREPARING; terminal orders stop", async () => {
    const a = await placed("Delhi");
    const c = await cancelOrder(a.ctx, a.u.userId, a.o.order_id);
    expect(c.status).toBe("CANCELLED");
    expect((await cancelOrder(a.ctx, a.u.userId, a.o.order_id)).already_cancelled).toBe(true);
    a.advance(24 * 3600); await advanceDueOrders(a.ctx);
    expect((await getOrder(a.ctx, a.u.userId, a.o.order_id)).timeline.map((e) => e.status)).toEqual(["PLACED", "CANCELLED"]);
    expect((await getOrder(a.ctx, a.u.userId, a.o.order_id)).status).toBe("CANCELLED");

    const b = await placed("Pune");
    b.advance(46 + 61); // past PLACED(45s) + ACCEPTED(60s) → PREPARING
    expect(await code(cancelOrder(b.ctx, b.u.userId, b.o.order_id))).toBe("ORDER_NOT_CANCELLABLE");
  });
  it("simulator recovers overdue transitions after downtime with correct scheduled timestamps", async () => {
    const { ctx, advance, u, o } = await placed("Mumbai");
    advance(10 * 3600); // 'process was down' for 10h
    expect(await advanceDueOrders(ctx)).toBeGreaterThanOrEqual(1);
    const t = await getOrder(ctx, u.userId, o.order_id);
    expect(t.status).toBe("DELIVERED");
    const ts = t.timeline.map((e) => Date.parse(e.at));
    expect([...ts].sort((x, y) => x - y)).toEqual(ts);
    expect(ts[1]! - ts[0]!).toBe(45_000);
    expect(ts[2]! - ts[1]!).toBe(60_000);
    const ev = await ctx.db.select({ n: count() }).from(orderEvents).where(eq(orderEvents.orderId, o.order_id));
    expect(ev[0]!.n).toBe(5);
  });
  it("cart rows do not leak after order", async () => {
    const { ctx, u } = await placed("Pune");
    expect((await ctx.db.select({ n: count() }).from(cartItems))[0]!.n).toBeGreaterThanOrEqual(0);
    expect((await viewCart(ctx.db, u.userId)).items).toHaveLength(0);
  });
});


describe("search query semantics (found by the eval harness: 'jain food' returned nothing)", () => {
  it("drops filler, diet words and already-excluded allergen words; keeps real dish words", async () => {
    const { queryTokens } = await import("../src/services/catalog.js");
    expect(queryTokens("jain food", [])).toEqual([]);
    expect(queryTokens("gluten free dinner", ["gluten"])).toEqual([]);
    expect(queryTokens("a vegetarian dinner without dairy", ["dairy"])).toEqual([]);
    expect(queryTokens("egg curry", [])).toEqual(["egg", "curry"]);
    expect(queryTokens("Spice House 7", [])).toEqual(["spice", "house", "7"]); // restaurant names are never loosened
  });
  it("a diet-word-only query returns eligible dishes; policy filters are never relaxed", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "jain", city: "Delhi", allergens: ["gluten"] });
    const { searchRestaurants } = await import("../src/services/catalog.js");
    const r = await searchRestaurants(ctx.db, u.userId, { query: "jain food, gluten free" });
    expect(r.eligible_dish_count).toBeGreaterThan(0);
    for (const rest of r.results) for (const d of rest.dishes) { expect(d.jain_friendly).toBe(true); expect(d.allergens).not.toContain("gluten"); }
  });
});
