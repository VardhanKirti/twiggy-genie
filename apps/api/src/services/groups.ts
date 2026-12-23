import { and, desc, eq, inArray } from "drizzle-orm";
import { evaluateDish, MAX_QTY_PER_LINE } from "@twiggy/core";
import type { Db } from "../db/client.js";
import { cartItems, carts, dishes, groupItems, groupMembers, groupOrders, restaurants, users } from "../db/schema.js";
import type { Ctx } from "../lib/ctx.js";
import { AppError } from "../lib/errors.js";
import { newId, randomToken, sha256 } from "../lib/ids.js";
import { mutateCart, viewCart, type CartOp } from "./cart.js";
import type { Tx } from "./checkout.js";
import { getMenu, toPolicyDish, toPolicyRestaurant } from "./catalog.js";
import { constraintsFor, lockedProfile, getProfile } from "./profile.js";

/**
 * Group ordering. Design decisions (documented in ARCHITECTURE.md):
 *  - SHARED-MEAL RULE: a dish may be added only if it is safe for every member (each member's own diet + allergens).
 *    The check re-runs at join and at checkout; errors never say WHOSE constraint blocked a dish (privacy).
 *  - The join link carries a 192-bit token; only its SHA-256 is stored; the host can rotate it. Joining needs an account.
 *  - Final checkout authority belongs to the host: finalize copies the group into the HOST's cart and the host then uses the
 *    normal preview → confirmation → place path (same policy engine, ₹2,000 and budget acknowledgements, audit trail).
 */
export const MAX_MEMBERS = 10;
export const GROUP_TTL_HOURS = 3;
/** The shared link is short-lived: friends join and add for 15 minutes. The host then has the rest of the group's life to check out. */
export const INVITE_TTL_MINUTES = 15;
type Group = typeof groupOrders.$inferSelect;

const inviteUntil = (now: Date) => new Date(now.getTime() + INVITE_TTL_MINUTES * 60_000);
const inviteClosed = (ctx: Ctx, g: Group) => !!g.inviteExpiresAt && g.inviteExpiresAt.getTime() <= ctx.now().getTime();
const linkExpired = () => new AppError("GROUP_CLOSED", "This invite link has expired. Ask the host for a new one.", { status: "link_expired" }, 409);
const notFound = () => new AppError("NOT_FOUND", "Group not found.", {}, 404);
const effectiveStatus = (ctx: Ctx, g: Group) => (["open", "locked"].includes(g.status) && g.expiresAt.getTime() <= ctx.now().getTime() ? "expired" : g.status);

async function groupFor(db: Db | Tx, id: string): Promise<Group> {
  const [g] = await db.select().from(groupOrders).where(eq(groupOrders.id, id)).limit(1);
  if (!g) throw notFound();
  return g;
}
async function memberIds(db: Db | Tx, groupId: string): Promise<string[]> {
  const rows: { u: string }[] = await db.select({ u: groupMembers.userId }).from(groupMembers).where(eq(groupMembers.groupId, groupId));
  return rows.map((m) => m.u);
}
/** Member-only access; non-members get the same 404 as a nonexistent group. */
async function asMember(ctx: Ctx, userId: string, groupId: string) {
  const g = await groupFor(ctx.db, groupId);
  if (!(await memberIds(ctx.db, groupId)).includes(userId)) throw notFound();
  return g;
}
function assertWritable(ctx: Ctx, g: Group, allowLocked = false) {
  const st = effectiveStatus(ctx, g);
  if (st === "open" || (allowLocked && st === "locked")) return;
  throw new AppError("GROUP_CLOSED", st === "expired" ? "This group order expired." : `This group order is ${st}.`, { status: st }, 409);
}

/** Violations of one dish across every given member's own constraints. Returns the count only: never who or why. */
async function conflictsFor(db: Db | Tx, dishId: string, memberUserIds: string[], ctx: Ctx) {
  const [d] = await db.select().from(dishes).where(eq(dishes.id, dishId)).limit(1);
  if (!d) throw new AppError("NOT_FOUND", `Dish ${dishId} does not exist.`, { dish_id: dishId }, 404);
  const [r] = await db.select().from(restaurants).where(eq(restaurants.id, d.restaurantId)).limit(1);
  let blocked = 0;
  for (const u of memberIds_unique(memberUserIds)) {
    const p = await getProfile(ctx.db, u);
    if (evaluateDish(constraintsFor(p), toPolicyDish(d), toPolicyRestaurant(r!)).length) blocked++;
  }
  return { dish: d, restaurant: r!, blocked };
}
const memberIds_unique = (a: string[]) => [...new Set(a)];

function newToken() { const token = "grp_" + randomToken(24); return { token, hash: sha256(token) }; }

export async function createGroup(ctx: Ctx, hostId: string, restaurantId: string) {
  const [r] = await ctx.db.select().from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  if (!r) throw new AppError("NOT_FOUND", "Restaurant not found.", {}, 404);
  const p = await getProfile(ctx.db, hostId);
  if (r.city !== p.city) throw new AppError("CITY_MISMATCH", `This restaurant is in ${r.city}; you deliver to ${p.city}.`);
  if (!r.isOpen) throw new AppError("RESTAURANT_CLOSED", "This restaurant is closed and cannot take orders.");
  // One shared cart at a time: a second one would hide the first, along with the friends in it.
  const current = (await activeGroup(ctx, hostId)).group;
  if (current) {
    if (current.restaurant.restaurant_id === restaurantId) return { group_id: current.group_id, ...(await rotateLink(ctx, hostId, current.group_id)) };
    if (current.members.length > 1) throw new AppError("CONFLICT", `Your friends are still in your shared cart at ${current.restaurant.name}. Stop sharing it before starting another.`, { group_id: current.group_id }, 409);
    await cancelGroup(ctx, hostId, current.group_id);
  }
  const { token, hash } = newToken();
  const id = newId("grp"); const now = ctx.now();
  await ctx.db.transaction(async (tx) => {
    await tx.insert(groupOrders).values({ id, hostUserId: hostId, restaurantId, city: r.city, tokenHash: hash, status: "open", createdAt: now, expiresAt: new Date(now.getTime() + GROUP_TTL_HOURS * 3600_000), inviteExpiresAt: inviteUntil(now) });
    await tx.insert(groupMembers).values({ groupId: id, userId: hostId, joinedAt: now });
  });
  return { group_id: id, join_token: token, invite_expires_at: inviteUntil(now).toISOString(), note: "Shown once. Valid for 15 minutes; make a new link if it expires or leaks." };
}

/**
 * "Want your friends to add to your cart?" The host's cart becomes a shared one: its lines are copied into a group as the host's own
 * picks, and a 15-minute link is issued. The solo cart is left untouched until checkout, so stopping the share loses nothing.
 */
export async function shareCart(ctx: Ctx, hostId: string) {
  const [cart] = await ctx.db.select().from(carts).where(eq(carts.userId, hostId));
  const lines = cart ? await ctx.db.select({ dishId: cartItems.dishId, quantity: cartItems.quantity }).from(cartItems).where(eq(cartItems.cartId, cart.id)) : [];
  if (!cart?.restaurantId || lines.length === 0) throw new AppError("EMPTY_CART", "Add a dish to your cart first, then share it.");
  const active = await activeGroup(ctx, hostId);
  if (active.group) throw new AppError("CONFLICT", "You already have a shared cart open.", { group_id: active.group.group_id }, 409);
  const created = await createGroup(ctx, hostId, cart.restaurantId);
  for (const l of lines) await setItem(ctx, hostId, created.group_id, l.dishId, l.quantity);
  return created;
}

/**
 * Cart changes from a menu, Genie or MCP by a host who is sharing that restaurant's cart reach the shared cart too, so no surface
 * shows a different cart. Both happen or neither: a dish unsafe for a friend is refused. Emptying your own cart leaves the share alone.
 */
export async function mutateShared(ctx: Ctx, userId: string, op: Exclude<CartOp, { kind: "clear" }>, opts: Parameters<typeof mutateCart>[3] = {}) {
  return ctx.db.transaction(async (tx) => {
    const scoped = { ...ctx, db: tx };
    const before = await viewCart(tx, userId);
    const after = await mutateCart(scoped, userId, op, opts);
    const g = (await activeGroup(scoped, userId)).group;
    if (g?.status !== "open") return after;
    const lines = (c: typeof after) => new Map(c.restaurant?.restaurant_id === g.restaurant.restaurant_id ? c.items.map((i) => [i.dish_id, i.quantity]) : []);
    const was = lines(before), now = lines(after);
    const mine = new Map(g.members.find((m) => m.is_you)!.items.map((i) => [i.dish_id, i.quantity]));
    for (const dishId of new Set([...was.keys(), ...now.keys()])) {
      const change = (now.get(dishId) ?? 0) - (was.get(dishId) ?? 0);
      if (change) await setItem(scoped, userId, g.group_id, dishId, Math.max(0, (mine.get(dishId) ?? 0) + change));
    }
    return after;
  });
}

/** An order of your own cart must not silently leave out what is in your open shared cart for the same restaurant. */
export async function assertShareIncluded(tx: Tx, hostId: string, restaurantId: string | null, now: Date, lines: { dishId: string; quantity: number }[]) {
  const open = await tx.select().from(groupOrders).where(and(eq(groupOrders.hostUserId, hostId), inArray(groupOrders.status, ["open", "locked"])));
  for (const g of open) {
    if (g.expiresAt.getTime() <= now.getTime() || (restaurantId && g.restaurantId !== restaurantId)) continue;
    if (g.inviteExpiresAt && g.inviteExpiresAt <= now && (await memberIds(tx, g.id)).length < 2) continue;
    const shared = await totalsByDish(tx, g.id);
    const own = new Map(lines.map((l) => [l.dishId, l.quantity]));
    if (shared.size && (shared.size !== own.size || [...shared].some(([d, q]) => own.get(d) !== q)))
      throw new AppError("GROUP_CONFLICT", "Your shared cart is still open and differs from your own cart. Use \"Checkout for everyone\" in the cart, or stop sharing first.", { group_id: g.id }, 409);
  }
}

/** The host's shared cart that is still being filled, if any. */
export async function activeGroup(ctx: Ctx, userId: string) {
  const rows = await ctx.db.select().from(groupOrders).where(and(eq(groupOrders.hostUserId, userId), inArray(groupOrders.status, ["open", "locked"]))).orderBy(desc(groupOrders.createdAt));
  // A link that ran out with nobody joining is not a shared cart any more: it must not stand in for the host's own cart.
  let live: Group | undefined;
  for (const g of rows) {
    if (effectiveStatus(ctx, g) === "expired") continue;
    if (inviteClosed(ctx, g) && (await memberIds(ctx.db, g.id)).length < 2) continue;
    live = g; break;
  }
  return { group: live ? await getGroup(ctx, userId, live.id) : null };
}

async function byToken(ctx: Ctx, token: string) {
  const [g] = await ctx.db.select().from(groupOrders).where(eq(groupOrders.tokenHash, sha256(token.slice(0, 200)))).limit(1);
  if (!g) throw new AppError("NOT_FOUND", "This invite link is invalid or was replaced.", {}, 404);
  return g;
}

/** What an invitee may see BEFORE joining: nothing about the host's address, profile or other members' orders. */
export async function previewJoin(ctx: Ctx, userId: string, token: string) {
  const g = await byToken(ctx, token);
  const [r] = await ctx.db.select({ name: restaurants.name, cuisine: restaurants.cuisine }).from(restaurants).where(eq(restaurants.id, g.restaurantId));
  const [h] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, g.hostUserId));
  const ids = await memberIds(ctx.db, g.id);
  return { group_id: g.id, restaurant: { restaurant_id: g.restaurantId, name: r!.name, cuisine: r!.cuisine }, host_name: h!.name, city: g.city, member_count: ids.length, status: effectiveStatus(ctx, g) === "open" && inviteClosed(ctx, g) ? "link_expired" : effectiveStatus(ctx, g), already_member: ids.includes(userId) };
}

async function withGroupLock<T>(ctx: Ctx, groupId: string, apply: (locked: Ctx) => Promise<T>) {
  return ctx.db.transaction(async tx => {
    await tx.select({ id: groupOrders.id }).from(groupOrders).where(eq(groupOrders.id, groupId)).for("update");
    return apply({ ...ctx, db: tx });
  });
}

export async function joinGroup(ctx: Ctx, userId: string, token: string) {
  const invite = await byToken(ctx, token);
  return withGroupLock(ctx, invite.id, async (ctx) => {
    const g = await byToken(ctx, token);
    const ids = await memberIds(ctx.db, g.id);
    if (ids.includes(userId)) return { group_id: g.id, already_member: true };
    assertWritable(ctx, g);
    if (inviteClosed(ctx, g)) throw linkExpired();
    const p = await getProfile(ctx.db, userId);
    if (p.city !== g.city) throw new AppError("CITY_MISMATCH", `This group delivers in ${g.city}; your city is ${p.city}.`);
    if (ids.length >= MAX_MEMBERS) throw new AppError("GROUP_CLOSED", "This group is full.", {}, 409);
    // Items already in the group must be safe for the newcomer too.
    const items = await ctx.db.select({ dishId: groupItems.dishId }).from(groupItems).where(eq(groupItems.groupId, g.id));
    for (const dishId of new Set(items.map((i) => i.dishId))) {
      const c = await conflictsFor(ctx.db, dishId, [userId], ctx);
      if (c.blocked) throw new AppError("GROUP_CONFLICT", "Some dishes already in this group aren't safe for your diet or allergens. Ask the host to remove them, or order separately.", {}, 409);
    }
    await ctx.db.insert(groupMembers).values({ groupId: g.id, userId, joinedAt: ctx.now() }).onConflictDoNothing();
    return { group_id: g.id, already_member: false };
  });
}

export async function setItem(ctx: Ctx, userId: string, groupId: string, dishId: string, quantity: number) {
  return withGroupLock(ctx, groupId, async (ctx) => {
    const g = await asMember(ctx, userId, groupId);
    assertWritable(ctx, g);
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QTY_PER_LINE)
      throw new AppError("INVALID_QUANTITY", `Quantity must be a whole number from 0 to ${MAX_QTY_PER_LINE}.`);
    if (quantity === 0) { await ctx.db.delete(groupItems).where(and(eq(groupItems.groupId, groupId), eq(groupItems.userId, userId), eq(groupItems.dishId, dishId))); return getGroup(ctx, userId, groupId); }
    if (g.hostUserId !== userId && inviteClosed(ctx, g)) { // friends may still take things off after the window, never add
      const [have] = await ctx.db.select({ q: groupItems.quantity }).from(groupItems).where(and(eq(groupItems.groupId, groupId), eq(groupItems.userId, userId), eq(groupItems.dishId, dishId)));
      if (quantity > (have?.q ?? 0)) throw linkExpired();
    }
    const members = await memberIds(ctx.db, groupId);
    const c = await conflictsFor(ctx.db, dishId, members, ctx);
    if (c.restaurant.id !== g.restaurantId) throw new AppError("DISH_RESTAURANT_MISMATCH", "That dish isn't on this group's restaurant menu.");
    if (!c.restaurant.isOpen) throw new AppError("RESTAURANT_CLOSED", "This restaurant is closed and cannot take orders.");
    if (c.blocked) throw new AppError("GROUP_CONFLICT", "That dish isn't safe for everyone in this group, so it can't be added.", {}, 409);
    await ctx.db.insert(groupItems).values({ groupId, userId, dishId, quantity }).onConflictDoUpdate({ target: [groupItems.groupId, groupItems.userId, groupItems.dishId], set: { quantity } });
    return getGroup(ctx, userId, groupId);
  });
}

/**
 * The group's menu as a member sees it. Every dish is listed: `blocked_by` is this member's own reason, and
 * `safe_for_group` is false when any other member's rules exclude it (never says whose, or why).
 */
export async function groupMenu(ctx: Ctx, userId: string, groupId: string) {
  const g = await asMember(ctx, userId, groupId);
  const mine = await getMenu(ctx.db, userId, g.restaurantId);
  const [r] = await ctx.db.select().from(restaurants).where(eq(restaurants.id, g.restaurantId));
  const rows = new Map((await ctx.db.select().from(dishes).where(eq(dishes.restaurantId, g.restaurantId))).map((d) => [d.id, toPolicyDish(d)]));
  const others: ReturnType<typeof constraintsFor>[] = [];
  for (const u of await memberIds(ctx.db, groupId)) if (u !== userId) others.push(constraintsFor(await getProfile(ctx.db, u)));
  return { ...mine, menu: mine.menu.map((d) => ({ ...d, safe_for_group: d.orderable && others.every((c) => evaluateDish(c, rows.get(d.dish_id)!, toPolicyRestaurant(r!)).length === 0) })) };
}

export async function getGroup(ctx: Ctx, userId: string, groupId: string) {
  const g = await asMember(ctx, userId, groupId);
  const ids = await memberIds(ctx.db, groupId);
  const us = await ctx.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids));
  const items = await ctx.db.select({ userId: groupItems.userId, dishId: groupItems.dishId, qty: groupItems.quantity, name: dishes.name, price: dishes.pricePaise, veg: dishes.vegType })
    .from(groupItems).innerJoin(dishes, eq(dishes.id, groupItems.dishId)).where(eq(groupItems.groupId, groupId));
  const [r] = await ctx.db.select().from(restaurants).where(eq(restaurants.id, g.restaurantId));
  const members = us.map((u) => {
    const mine = items.filter((i) => i.userId === u.id);
    // user ids are only shown to the host (needed to remove a member)
    return {
      user_id: u.id === userId || g.hostUserId === userId ? u.id : undefined, name: u.name, is_host: u.id === g.hostUserId, is_you: u.id === userId,
      items: mine.map((i) => ({ dish_id: i.dishId, name: i.name, quantity: i.qty, unit_price_inr: i.price / 100, line_total_inr: (i.price * i.qty) / 100, veg_type: i.veg })),
      subtotal_inr: mine.reduce((s, i) => s + i.price * i.qty, 0) / 100,
    };
  }).sort((a, b) => Number(b.is_host) - Number(a.is_host) || a.name.localeCompare(b.name));
  const totalPaise = items.reduce((s, i) => s + i.price * i.qty, 0);
  return {
    group_id: g.id, status: effectiveStatus(ctx, g), is_host: g.hostUserId === userId, restaurant: { restaurant_id: r!.id, name: r!.name, cuisine: r!.cuisine, is_open: r!.isOpen },
    city: g.city, expires_at: g.expiresAt.toISOString(), invite_expires_at: g.inviteExpiresAt?.toISOString() ?? null, order_id: g.status === "placed" ? g.orderId : null, members, total_inr: totalPaise / 100, max_members: MAX_MEMBERS,
    rule: "Every dish must be safe for every member. Payment and delivery are simulated; the host checks out for the whole group.",
  };
}

async function hostOnly(ctx: Ctx, userId: string, groupId: string) {
  const g = await asMember(ctx, userId, groupId);
  if (g.hostUserId !== userId) throw new AppError("FORBIDDEN", "Only the host can do that.", {}, 403);
  return g;
}
export async function setLocked(ctx: Ctx, userId: string, groupId: string, locked: boolean) {
  return withGroupLock(ctx, groupId, async (ctx) => {
    const g = await hostOnly(ctx, userId, groupId);
    const st = effectiveStatus(ctx, g);
    if (st !== "open" && st !== "locked") throw new AppError("GROUP_CLOSED", `This group order is ${st}.`, {}, 409);
    await ctx.db.update(groupOrders).set({ status: locked ? "locked" : "open" }).where(eq(groupOrders.id, groupId));
    return getGroup(ctx, userId, groupId);
  });
}
export async function rotateLink(ctx: Ctx, userId: string, groupId: string) {
  return withGroupLock(ctx, groupId, async (ctx) => {
    await hostOnly(ctx, userId, groupId);
    const { token, hash } = newToken();
    const until = inviteUntil(ctx.now());
    await ctx.db.update(groupOrders).set({ tokenHash: hash, inviteExpiresAt: until }).where(eq(groupOrders.id, groupId));
    return { join_token: token, invite_expires_at: until.toISOString(), note: "The previous link no longer works. This one is valid for 15 minutes." };
  });
}
export async function removeMember(ctx: Ctx, userId: string, groupId: string, memberId: string) {
  return withGroupLock(ctx, groupId, async (ctx) => {
    const g = await hostOnly(ctx, userId, groupId);
    assertWritable(ctx, g, true);
    if (memberId === g.hostUserId) throw new AppError("VALIDATION_ERROR", "The host can't be removed. Cancel the group instead.");
    await ctx.db.transaction(async (tx) => {
      await tx.delete(groupItems).where(and(eq(groupItems.groupId, groupId), eq(groupItems.userId, memberId)));
      await tx.delete(groupMembers).where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, memberId)));
    });
    return getGroup(ctx, userId, groupId);
  });
}
export async function leaveGroup(ctx: Ctx, userId: string, groupId: string) {
  return withGroupLock(ctx, groupId, async (ctx) => {
    const g = await asMember(ctx, userId, groupId);
    if (g.hostUserId === userId) throw new AppError("VALIDATION_ERROR", "The host can't leave. Cancel the group instead.");
    assertWritable(ctx, g, true);
    await ctx.db.transaction(async (tx) => {
      await tx.delete(groupItems).where(and(eq(groupItems.groupId, groupId), eq(groupItems.userId, userId)));
      await tx.delete(groupMembers).where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
    });
    return { left: true };
  });
}
export async function cancelGroup(ctx: Ctx, userId: string, groupId: string) {
  return withGroupLock(ctx, groupId, async (ctx) => {
    const g = await hostOnly(ctx, userId, groupId);
    if (["placed", "cancelled"].includes(g.status)) throw new AppError("GROUP_CLOSED", `This group order is ${g.status}.`, {}, 409);
    await ctx.db.update(groupOrders).set({ status: "cancelled" }).where(eq(groupOrders.id, groupId));
    return getGroup(ctx, userId, groupId);
  });
}

/** Aggregate quantity per dish across members. */
async function totalsByDish(db: Db | Tx, groupId: string) {
  const rows = await db.select({ dishId: groupItems.dishId, q: groupItems.quantity }).from(groupItems).where(eq(groupItems.groupId, groupId));
  const m = new Map<string, number>(); for (const r of rows) m.set(r.dishId, (m.get(r.dishId) ?? 0) + r.q);
  return m;
}

/**
 * Host-only. Re-validates every dish against every CURRENT member, then fills the host's cart. The host's cart is replaced
 * (the UI says so). Nothing is ordered here: the host still goes through preview → explicit approval → place.
 */
export async function finalizeGroup(ctx: Ctx, userId: string, groupId: string) {
  return ctx.db.transaction(async (tx) => {
    const scoped = { ...ctx, db: tx };
    await lockedProfile(tx, userId);
    await tx.select({ id: groupOrders.id }).from(groupOrders).where(eq(groupOrders.id, groupId)).for("update");
    const g = await hostOnly(scoped, userId, groupId);
    assertWritable(scoped, g, true);
    const totals = await totalsByDish(scoped.db, groupId);
    if (totals.size === 0) throw new AppError("EMPTY_CART", "Nobody has added any dishes yet.");
    const members = await memberIds(scoped.db, groupId);
    for (const [dishId, qty] of totals) {
      if (qty > MAX_QTY_PER_LINE) throw new AppError("INVALID_QUANTITY", `Together the group asked for ${qty} of one dish; the limit is ${MAX_QTY_PER_LINE} per dish.`, { dish_id: dishId });
      const c = await conflictsFor(scoped.db, dishId, members, scoped);
      if (c.blocked) throw new AppError("GROUP_CONFLICT", "A dish in this group is no longer safe for everyone. Remove it and try again.", {}, 409);
    }
    await mutateCart(scoped, userId, { kind: "clear" });
    for (const [dishId, qty] of totals) await mutateCart(scoped, userId, { kind: "add", dishId, qty });
    await tx.update(carts).set({ groupId }).where(eq(carts.userId, userId));
    await scoped.db.update(groupOrders).set({ status: "checkout" }).where(eq(groupOrders.id, groupId));
    return { group_id: groupId, status: "checkout", next: "/checkout" };
  });
}

/** Bind the exact group and its members to the current checkout transaction. */
export async function validateGroupCheckout(tx: Tx, groupId: string, hostId: string, restaurantId: string, now: Date, lines: { dishId: string; quantity: number }[]) {
  const [g] = await tx.select().from(groupOrders).where(and(eq(groupOrders.id, groupId), eq(groupOrders.hostUserId, hostId), eq(groupOrders.status, "checkout"), eq(groupOrders.restaurantId, restaurantId))).limit(1).for("update");
  if (!g || g.expiresAt.getTime() <= now.getTime()) throw new AppError("GROUP_CLOSED", "This group is no longer awaiting checkout.", {}, 409);
  const want = await totalsByDish(tx, g.id);
  const got = new Map(lines.map((l) => [l.dishId, l.quantity]));
  if (want.size !== got.size || [...want].some(([d, q]) => got.get(d) !== q)) throw new AppError("GROUP_CONFLICT", "Group quantities changed. Review the group before ordering.", {}, 409);
  const members = (await memberIds(tx, g.id)).sort();
  const [restaurant] = await tx.select().from(restaurants).where(eq(restaurants.id, restaurantId));
  const selected = await tx.select().from(dishes).where(inArray(dishes.id, [...got.keys()]));
  for (const userId of members) {
    const profile = await lockedProfile(tx, userId);
    if (selected.some(d => evaluateDish(constraintsFor(profile), toPolicyDish(d), toPolicyRestaurant(restaurant!)).length))
      throw new AppError("GROUP_CONFLICT", "A group member's constraints changed. Review the group before ordering.", {}, 409);
  }

}

/** The user's recent groups (as host or member), newest first. */
export async function listGroups(ctx: Ctx, userId: string) {
  const mine = await ctx.db.select({ id: groupMembers.groupId }).from(groupMembers).where(eq(groupMembers.userId, userId));
  if (!mine.length) return { groups: [] };
  const gs = await ctx.db.select().from(groupOrders).where(inArray(groupOrders.id, mine.map((m) => m.id)));
  const rs = new Map((await ctx.db.select({ id: restaurants.id, name: restaurants.name }).from(restaurants)).map((r) => [r.id, r.name]));
  const out = [];
  for (const g of gs.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 10))
    out.push({ group_id: g.id, restaurant: rs.get(g.restaurantId) ?? "", status: effectiveStatus(ctx, g), is_host: g.hostUserId === userId, member_count: (await memberIds(ctx.db, g.id)).length, created_at: g.createdAt.toISOString() });
  return { groups: out };
}
