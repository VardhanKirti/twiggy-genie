import { describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { dishes, orderEvents, orders } from "../src/db/schema.js";
import { mutateCart } from "../src/services/cart.js";
import { placeOrder, previewOrder } from "../src/services/checkout.js";
import { advanceDueOrders, cancelOrder, getOrder } from "../src/services/orders.js";
import { createSession, destroySession, issueToken, userFromBearer, userFromSession } from "../src/services/auth.js";
import { evalUser, findDish, harness } from "./helpers.js";

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
const FLOW = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

async function order(h: Awaited<ReturnType<typeof harness>>, city: (typeof CITIES)[number]) {
  const u = await evalUser(h.ctx, { diet: "veg", city, budget: 5000 });
  const d = await findDish(h.ctx, (x, r) => r.isOpen && x.vegType === "veg" && x.allergens.length === 0, city);
  await mutateCart(h.ctx, u.userId, { kind: "add", dishId: d.id, qty: 1 });
  const p = await previewOrder(h.ctx, u.userId);
  const o = await placeOrder(h.ctx, u.userId, { confirmationId: p.confirmation_id });
  return { u, orderId: (o as { order_id: string }).order_id };
}

describe("simulator soak: many orders, parallel workers", () => {
  it("24 concurrent orders reach DELIVERED exactly once each with ordered, gap-free, duplicate-free events", async () => {
    const h = await harness();
    const placed = await Promise.all(Array.from({ length: 24 }, (_, i) => order(h, CITIES[i % CITIES.length]!)));
    const ids = placed.map((p) => p.orderId);
    expect(new Set(ids).size).toBe(24);

    // Three workers tick simultaneously, repeatedly, with time jumping forward in uneven steps (including a long "downtime" gap).
    for (const jump of [30, 50, 90, 400, 900, 3600, 24 * 3600]) {
      h.advance(jump);
      await Promise.all([advanceDueOrders(h.ctx), advanceDueOrders(h.ctx), advanceDueOrders(h.ctx)]);
    }
    const rows = await h.ctx.db.select().from(orders).where(inArray(orders.id, ids));
    expect(rows.every((r) => r.status === "DELIVERED")).toBe(true);
    expect(rows.every((r) => r.nextTransitionAt === null)).toBe(true);

    const events = await h.ctx.db.select().from(orderEvents).where(inArray(orderEvents.orderId, ids));
    for (const id of ids) {
      const ev = events.filter((e) => e.orderId === id).sort((a, b) => a.seq - b.seq);
      expect(ev.map((e) => e.status), id).toEqual(FLOW);                                 // each state exactly once, never backward
      for (let i = 1; i < ev.length; i++) expect(ev[i]!.at.getTime()).toBeGreaterThanOrEqual(ev[i - 1]!.at.getTime());
    }
  });

  it("a terminal order is never touched again by later ticks", async () => {
    const h = await harness();
    const { orderId } = await order(h, "Pune");
    h.advance(24 * 3600); await advanceDueOrders(h.ctx);
    const before = await h.ctx.db.select().from(orderEvents).where(eq(orderEvents.orderId, orderId));
    h.advance(7 * 24 * 3600);
    await Promise.all([advanceDueOrders(h.ctx), advanceDueOrders(h.ctx)]);
    expect((await h.ctx.db.select().from(orderEvents).where(eq(orderEvents.orderId, orderId))).length).toBe(before.length);
  });

  it("cancel racing the worker ends in exactly one consistent terminal state, never both", async () => {
    const h = await harness();
    const racers = await Promise.all(Array.from({ length: 8 }, () => order(h, "Delhi")));
    h.advance(100); // some orders are mid-flight when the race starts
    const results = await Promise.all(racers.flatMap((r) => [
      cancelOrder(h.ctx, r.u.userId, r.orderId).then(() => "cancelled" as const, () => "refused" as const),
      advanceDueOrders(h.ctx).then(() => "tick" as const),
    ]));
    expect(results.filter((x) => x !== "tick").length).toBe(8);
    h.advance(24 * 3600); await advanceDueOrders(h.ctx);
    for (const r of racers) {
      const ev = (await h.ctx.db.select().from(orderEvents).where(eq(orderEvents.orderId, r.orderId))).sort((a, b) => a.seq - b.seq).map((e) => e.status);
      const final = ev[ev.length - 1];
      expect(["DELIVERED", "CANCELLED"], r.orderId).toContain(final);
      expect(ev.includes("CANCELLED") && ev.includes("DELIVERED"), `${r.orderId} is both cancelled and delivered`).toBe(false);
      expect(new Set(ev).size).toBe(ev.length);
      expect((await getOrder(h.ctx, r.u.userId, r.orderId) as { status: string }).status).toBe(final);
    }
  });

  it("two checkouts of the same preview concurrently create exactly one order", async () => {
    const h = await harness();
    const u = await evalUser(h.ctx, { diet: "veg", city: "Chennai", budget: 5000 });
    const d = await findDish(h.ctx, (x, r) => r.isOpen && x.vegType === "veg" && x.allergens.length === 0, "Chennai");
    await mutateCart(h.ctx, u.userId, { kind: "add", dishId: d.id, qty: 1 });
    const p = await previewOrder(h.ctx, u.userId);
    const r = await Promise.allSettled(Array.from({ length: 6 }, () => placeOrder(h.ctx, u.userId, { confirmationId: p.confirmation_id })));
    const mine = await h.ctx.db.select().from(orders).where(eq(orders.userId, u.userId));
    expect(mine.length).toBe(1);
    expect(r.filter((x) => x.status === "fulfilled").length).toBeGreaterThanOrEqual(1); // idempotent retries may return the same order
    void dishes;
  });
});

describe("session and token expiry", () => {
  it("a session works until exactly its expiry, then stops; logout invalidates immediately", async () => {
    const h = await harness();
    const u = await evalUser(h.ctx, { diet: "veg", city: "Pune" });
    const s = await createSession(h.ctx, u.userId);
    expect(await userFromSession(h.ctx, s.cookie)).toBe(u.userId);
    h.clock.t = s.expiresAt.getTime() - 1;
    expect(await userFromSession(h.ctx, s.cookie)).toBe(u.userId);
    h.clock.t = s.expiresAt.getTime();
    expect(await userFromSession(h.ctx, s.cookie)).toBeNull();

    h.clock.t = Date.parse("2026-01-01T12:00:00Z");
    const s2 = await createSession(h.ctx, u.userId);
    await destroySession(h.ctx, s2.cookie);
    expect(await userFromSession(h.ctx, s2.cookie)).toBeNull();
    expect(await userFromSession(h.ctx, "not-a-real-cookie")).toBeNull();
  });

  it("bearer tokens expire on schedule and a garbage token resolves to nobody", async () => {
    const h = await harness();
    const u = await evalUser(h.ctx, { diet: "veg", city: "Pune" });
    const t = await issueToken(h.ctx, u.userId, "user", 60_000);
    expect(await userFromBearer(h.ctx, t)).toBe(u.userId);
    h.advance(59); expect(await userFromBearer(h.ctx, t)).toBe(u.userId);
    h.advance(2); expect(await userFromBearer(h.ctx, t)).toBeNull();
    expect(await userFromBearer(h.ctx, "tok_" + "x".repeat(40))).toBeNull();
  });
});

it.runIf(process.env.TEST_DATABASE_URL)("serializes conversations across database sessions and releases locks after failure", async () => {
  const { h } = await harness();
  const lock = h.withConversationLock!;
  await lock("concurrency-regression", async () => {
    await expect(lock("concurrency-regression", async () => {})).rejects.toMatchObject({ code: "CONFLICT" });
    await lock("another-conversation", async () => {});
  });
  await expect(lock("concurrency-regression", async () => { throw new Error("interrupted"); })).rejects.toThrow("interrupted");
  await lock("concurrency-regression", async () => {});
});
