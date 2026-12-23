import { and, asc, desc, eq, inArray, lte, isNotNull, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { orderEvents, orderItems, orders, restaurants } from "../db/schema.js";
import type { Ctx } from "../lib/ctx.js";
import { AppError } from "../lib/errors.js";
import { CANCELLABLE, FORWARD, STAGE_SECONDS, canTransition, isTerminal, type OrderStatus } from "../lib/lifecycle.js";
import { activityVersion, markOrdersIdle, ordersMayBePending } from "../lib/activity.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type OrderRow = typeof orders.$inferSelect;

/** Seconds the order spends in `status` before moving on (at SIM_SPEED=1). */
function stageSeconds(o: OrderRow, status: OrderStatus): number {
  switch (status) {
    case "PLACED": return STAGE_SECONDS.PLACED;
    case "ACCEPTED": return STAGE_SECONDS.ACCEPTED;
    case "PREPARING": return o.prepMinutes * 60;
    case "OUT_FOR_DELIVERY": return Math.max(60, o.travelMinutes * 60);
    default: return 0;
  }
}

/**
 * Apply every transition that is overdue as of `now`, one legal step at a time, stamping each
 * event with its SCHEDULED time (deterministic; independent of when the worker happened to run).
 * Caller must hold the row lock. Recovers cleanly after downtime/restart.
 */
async function settle(tx: Tx, o: OrderRow, ctx: Ctx): Promise<OrderRow> {
  let cur = o;
  while (cur.nextTransitionAt && cur.nextTransitionAt.getTime() <= ctx.now().getTime() && !isTerminal(cur.status)) {
    const to = FORWARD[cur.status as OrderStatus];
    if (!to || !canTransition(cur.status as OrderStatus, to)) break;
    const at = cur.nextTransitionAt;
    const next = isTerminal(to) ? null : new Date(at.getTime() + (stageSeconds(cur, to) * 1000) / ctx.simSpeed);
    const [upd] = await tx.update(orders).set({ status: to, nextTransitionAt: next })
      .where(and(eq(orders.id, cur.id), eq(orders.status, cur.status))).returning(); // guarded: no duplicate/backward moves
    if (!upd) break;
    await tx.insert(orderEvents).values({ orderId: cur.id, userId: cur.userId, status: to, at });
    cur = upd;
  }
  return cur;
}

/** Worker tick: advance due orders. `SKIP LOCKED` lets several workers run safely. */
export async function advanceDueOrders(ctx: Ctx, limit = 50): Promise<number> {
  return ctx.db.transaction(async (tx) => {
    const due = await tx.select().from(orders)
      .where(and(isNotNull(orders.nextTransitionAt), lte(orders.nextTransitionAt, ctx.now())))
      .orderBy(asc(orders.nextTransitionAt)).limit(limit).for("update", { skipLocked: true });
    let n = 0;
    for (const o of due) { const before = o.status; const after = await settle(tx, o, ctx); if (after.status !== before) n++; }
    return n;
  });
}

/**
 * One simulator pass for the background worker. Returns null (and runs NO database query) while nothing is in flight.
 * It goes idle only when a query proves that no order has a pending transition.
 */
export async function simulatorTick(ctx: Ctx): Promise<number | null> {
  if (!ordersMayBePending()) return null;
  const seen = activityVersion();
  const n = await advanceDueOrders(ctx);
  if (n === 0) {
    const [inFlight] = await ctx.db.select({ id: orders.id }).from(orders).where(isNotNull(orders.nextTransitionAt)).limit(1);
    if (!inFlight) markOrdersIdle(seen);
  }
  return n;
}

export async function getOrder(ctx: Ctx, userId: string, orderId: string) {
  const row = await ctx.db.transaction(async (tx) => {
    const [o] = await tx.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.userId, userId))).for("update");
    if (!o) return null;
    return settle(tx, o, ctx);
  });
  if (!row) throw new AppError("NOT_FOUND", "Order not found.", { order_id: orderId }, 404);
  return orderView(ctx, row);
}

async function orderView(ctx: Ctx, o: OrderRow) {
  const [items, events, [r]] = await Promise.all([
    ctx.db.select().from(orderItems).where(eq(orderItems.orderId, o.id)),
    ctx.db.select().from(orderEvents).where(eq(orderEvents.orderId, o.id)).orderBy(asc(orderEvents.seq)),
    ctx.db.select({ name: restaurants.name }).from(restaurants).where(eq(restaurants.id, o.restaurantId)),
  ]);
  const dueMs = o.placedAt.getTime() + (o.etaMinutes * 60_000) / ctx.simSpeed;
  const remaining = isTerminal(o.status) ? 0 : Math.max(0, Math.ceil((dueMs - ctx.now().getTime()) / 60_000));
  return {
    order_id: o.id, status: o.status, restaurant: { restaurant_id: o.restaurantId, name: r?.name ?? "" },
    items: items.map((i) => ({ dish_id: i.dishId, name: i.name, quantity: i.quantity, unit_price_inr: i.unitPricePaise / 100 })),
    total_inr: o.totalPaise / 100, total_paise: o.totalPaise,
    delivery: { address: o.addressLine, city: o.city },
    placed_at: o.placedAt.toISOString(),
    eta_minutes: o.etaMinutes, minutes_remaining: remaining,
    cancellable: CANCELLABLE.includes(o.status as OrderStatus),
    timeline: events.map((e) => ({ seq: e.seq, status: e.status, at: e.at.toISOString() })),
    simulated: { delivery: true, payment: true, note: "Demo platform: status changes are simulated; no real food, rider or payment exists." },
  };
}

export async function listOrders(ctx: Ctx, userId: string, limit = 20) {
  const rows = await ctx.db.select({ id: orders.id }).from(orders).where(eq(orders.userId, userId)).orderBy(desc(orders.placedAt)).limit(Math.min(limit, 50));
  return Promise.all(rows.map((r) => getOrder(ctx, userId, r.id)));
}

/** Race-safe: row lock + guarded transition. Overdue progress is settled first so the decision uses true state. */
export async function cancelOrder(ctx: Ctx, userId: string, orderId: string) {
  const result = await ctx.db.transaction(async (tx) => {
    const [o0] = await tx.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.userId, userId))).for("update");
    if (!o0) throw new AppError("NOT_FOUND", "Order not found.", { order_id: orderId }, 404);
    const o = await settle(tx, o0, ctx);
    if (o.status === "CANCELLED") return { already: true };
    if (!CANCELLABLE.includes(o.status as OrderStatus))
      throw new AppError("ORDER_NOT_CANCELLABLE", `Order is ${o.status} and can no longer be cancelled (allowed only while PLACED or ACCEPTED).`, { status: o.status });
    const [upd] = await tx.update(orders).set({ status: "CANCELLED", nextTransitionAt: null, cancelledAt: ctx.now() })
      .where(and(eq(orders.id, o.id), inArray(orders.status, [...CANCELLABLE]))).returning();
    if (!upd) throw new AppError("ORDER_NOT_CANCELLABLE", "Order state changed; cannot cancel.", {});
    await tx.insert(orderEvents).values({ orderId: o.id, userId, status: "CANCELLED", at: ctx.now() });
    return { already: false };
  });
  return { ...(await getOrder(ctx, userId, orderId)), already_cancelled: result.already };
}

/** Events after `afterSeq`, strictly scoped to the owner. Used by SSE (reconnect via Last-Event-ID). */
export async function eventsSince(db: Db, userId: string, orderId: string, afterSeq: number) {
  return db.select().from(orderEvents)
    .where(and(eq(orderEvents.orderId, orderId), eq(orderEvents.userId, userId), sql`${orderEvents.seq} > ${afterSeq}`))
    .orderBy(asc(orderEvents.seq));
}
