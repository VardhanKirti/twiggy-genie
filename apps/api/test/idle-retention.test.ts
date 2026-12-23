import { describe, expect, it, vi } from "vitest";
import { eq, isNull } from "drizzle-orm";
import { carts, dishes, orderItems, orders, restaurants, users } from "../src/db/schema.js";
import { mutateCart } from "../src/services/cart.js";
import { placeOrder, previewOrder } from "../src/services/checkout.js";
import { getOrder, simulatorTick } from "../src/services/orders.js";
import { purgeExpiredVisitorData } from "../src/services/retention.js";
import { activityVersion, markOrdersActive, markOrdersIdle, ordersMayBePending } from "../src/lib/activity.js";
import { evalUser, findDish, harness } from "./helpers.js";

async function placeOne(h: Awaited<ReturnType<typeof harness>>) {
  const u = await evalUser(h.ctx, { diet: "veg", city: "Bengaluru", budget: 5000 });
  const d = await findDish(h.ctx, (x, r) => r.isOpen && x.vegType === "veg" && x.allergens.length === 0, "Bengaluru");
  await mutateCart(h.ctx, u.userId, { kind: "add", dishId: d.id, qty: 1 });
  const p = await previewOrder(h.ctx, u.userId);
  const o = await placeOrder(h.ctx, u.userId, { confirmationId: p.confirmation_id });
  return { u, orderId: (o as { order_id: string }).order_id };
}

describe("idle-friendly simulator worker (lets a serverless database sleep)", () => {
  it("the activity flag: idle only if nothing was placed since it was read", () => {
    markOrdersActive();
    const seen = activityVersion();
    markOrdersActive(); // an order lands between the worker's check and its decision
    markOrdersIdle(seen);
    expect(ordersMayBePending()).toBe(true); // the stale decision is ignored
    markOrdersIdle(activityVersion());
    expect(ordersMayBePending()).toBe(false);
    markOrdersActive();
    expect(ordersMayBePending()).toBe(true);
  });

  it("runs NO database query while idle, wakes on placement, and goes idle again once everything is delivered", async () => {
    const h = await harness();
    // drain whatever earlier tests in this file left in flight
    h.advance(24 * 3600); await simulatorTick(h.ctx); await simulatorTick(h.ctx);
    expect(ordersMayBePending()).toBe(false);

    const sel = vi.spyOn(h.ctx.db, "select");
    const trx = vi.spyOn(h.ctx.db, "transaction"); // advanceDueOrders runs inside a transaction
    expect(await simulatorTick(h.ctx)).toBeNull();
    expect(await simulatorTick(h.ctx)).toBeNull();
    expect(sel).not.toHaveBeenCalled(); // idle = zero queries
    expect(trx).not.toHaveBeenCalled();
    // control: the same spies DO see a tick when the worker is awake, so the assertions above can fail
    markOrdersActive();
    await simulatorTick(h.ctx);
    expect(trx).toHaveBeenCalled();
    expect(sel).toHaveBeenCalled();
    sel.mockRestore(); trx.mockRestore();
    await simulatorTick(h.ctx); // settle back to idle

    const { orderId, u } = await placeOne(h);
    expect(ordersMayBePending()).toBe(true); // placing an order woke the worker
    expect(await simulatorTick(h.ctx)).not.toBeNull();
    expect(ordersMayBePending()).toBe(true); // not due yet: stays awake while the order is in flight

    h.advance(24 * 3600);
    await simulatorTick(h.ctx); await simulatorTick(h.ctx);
    expect((await getOrder(h.ctx, u.userId, orderId)).status).toBe("DELIVERED");
    await simulatorTick(h.ctx);
    expect(ordersMayBePending()).toBe(false);
  });

  it("a restart is safe: the flag starts true semantics are recovered by marking active and ticking once", async () => {
    const h = await harness();
    const { orderId, u } = await placeOne(h);
    markOrdersIdle(activityVersion()); // simulate: worker thinks idle (e.g. a lost wake-up)
    h.advance(24 * 3600);
    // orders still advance when read, independent of the worker
    expect((await getOrder(h.ctx, u.userId, orderId)).status).toBe("DELIVERED");
    markOrdersActive(); // what a fresh process does by default
    expect(await simulatorTick(h.ctx)).not.toBeNull();
  });
});

describe("visitor-data retention", () => {
  it("deletes accounts older than N days with everything they own, and nothing else", async () => {
    const h = await harness();
    const [r0, d0] = [await h.ctx.db.select().from(restaurants), await h.ctx.db.select().from(dishes)];

    const old = await placeOne(h);   // has an order, a profile, a token
    const oldCart = await evalUser(h.ctx, { diet: "veg", city: "Bengaluru" });
    const d = await findDish(h.ctx, (x, r) => r.isOpen && x.vegType === "veg" && x.allergens.length === 0, "Bengaluru");
    await mutateCart(h.ctx, oldCart.userId, { kind: "add", dishId: d.id, qty: 1 });
    const fresh = await placeOne(h); // created "now": must survive

    const eightDaysAgo = new Date(h.ctx.now().getTime() - 8 * 86_400_000);
    for (const id of [old.u.userId, oldCart.userId]) await h.ctx.db.update(users).set({ createdAt: eightDaysAgo }).where(eq(users.id, id));

    const res = await purgeExpiredVisitorData(h.ctx, 7);
    expect(res.users).toBeGreaterThanOrEqual(2);

    expect(await h.ctx.db.select().from(users).where(eq(users.id, old.u.userId))).toHaveLength(0);
    expect(await h.ctx.db.select().from(orders).where(eq(orders.id, old.orderId))).toHaveLength(0);
    expect(await h.ctx.db.select().from(carts).where(eq(carts.userId, oldCart.userId))).toHaveLength(0);
    const orphans = await h.ctx.db.select({ id: orderItems.orderId }).from(orderItems).leftJoin(orders, eq(orders.id, orderItems.orderId)).where(isNull(orders.id));
    expect(orphans).toHaveLength(0); // no order line left behind without its order

    expect(await h.ctx.db.select().from(users).where(eq(users.id, fresh.u.userId))).toHaveLength(1);
    expect(await h.ctx.db.select().from(orders).where(eq(orders.id, fresh.orderId))).toHaveLength(1);
    expect((await h.ctx.db.select().from(restaurants)).length).toBe(r0.length); // catalogue untouched
    expect((await h.ctx.db.select().from(dishes)).length).toBe(d0.length);
  });

  it("is a no-op when disabled (0 or negative) and is idempotent", async () => {
    const h = await harness();
    expect(await purgeExpiredVisitorData(h.ctx, 0)).toEqual({ users: 0, audit_events: 0 });
    expect(await purgeExpiredVisitorData(h.ctx, -3)).toEqual({ users: 0, audit_events: 0 });
    const a = await purgeExpiredVisitorData(h.ctx, 7); const b = await purgeExpiredVisitorData(h.ctx, 7);
    expect(a.users).toBeGreaterThanOrEqual(0); expect(b.users).toBe(0);
  });
});
