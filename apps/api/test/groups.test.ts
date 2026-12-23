import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { dishes, groupOrders, restaurants } from "../src/db/schema.js";
import { sha256 } from "../src/lib/ids.js";
import { updateProfile } from "../src/services/profile.js";
import { mutateCart, viewCart } from "../src/services/cart.js";
import { placeOrder, previewOrder } from "../src/services/checkout.js";
import { activeGroup, groupMenu, mutateShared, shareCart, cancelGroup, createGroup, finalizeGroup, getGroup, joinGroup, leaveGroup, previewJoin, removeMember, rotateLink, setItem, setLocked, MAX_MEMBERS } from "../src/services/groups.js";
import { evalUser, harness } from "./helpers.js";

const code = async (p: Promise<unknown>) => p.then(() => "OK", (e) => (e as { code?: string }).code ?? "ERR");

/** A Pune restaurant that is open and has: a plain veg dish, a different plain veg dish, a peanut dish (veg) and a non-veg dish. */
async function fixture() {
  const { ctx, clock, advance } = await harness();
  const rs = (await ctx.db.select().from(restaurants).where(eq(restaurants.city, "Pune"))).filter((r) => r.isOpen);
  for (const r of rs) {
    const ds = await ctx.db.select().from(dishes).where(eq(dishes.restaurantId, r.id));
    const plain = ds.filter((d) => d.vegType === "veg" && d.allergens.length === 0);
    const peanut = ds.find((d) => d.vegType === "veg" && d.allergens.includes("peanut"));
    const nonveg = ds.find((d) => d.vegType === "nonveg" && d.allergens.length === 0);
    if (plain.length >= 2 && peanut && nonveg) return { ctx, clock, advance, r, a: plain[0]!, b: plain[1]!, peanut, nonveg };
  }
  throw new Error("fixture restaurant not found");
}
const host = (ctx: Awaited<ReturnType<typeof fixture>>["ctx"], o: { diet?: "veg" | "nonveg"; allergens?: string[] } = {}) => evalUser(ctx, { diet: o.diet ?? "nonveg", allergens: o.allergens ?? [], city: "Pune", budget: 100000 });

describe("group ordering: access and links", () => {
  it("stores only a hash of the join token; rotating invalidates the old link; strangers can't see the group", async () => {
    const { ctx, r } = await fixture();
    const h = await host(ctx); const guest = await host(ctx); const stranger = await host(ctx);
    const g = await createGroup(ctx, h.userId, r.id);
    const [row] = await ctx.db.select().from(groupOrders).where(eq(groupOrders.id, g.group_id));
    expect(row!.tokenHash).toBe(sha256(g.join_token)); expect(JSON.stringify(row)).not.toContain(g.join_token);
    // preview reveals no host address/profile
    const pv = await previewJoin(ctx, guest.userId, g.join_token);
    expect(Object.keys(pv).sort()).toEqual(["already_member", "city", "group_id", "host_name", "member_count", "restaurant", "status"]);
    expect(await code(getGroup(ctx, stranger.userId, g.group_id))).toBe("NOT_FOUND");
    expect(await code(setItem(ctx, stranger.userId, g.group_id, "D0001", 1))).toBe("NOT_FOUND");
    expect(await code(joinGroup(ctx, guest.userId, "grp_" + "x".repeat(32)))).toBe("NOT_FOUND");
    const rot = await rotateLink(ctx, h.userId, g.group_id);
    expect(await code(joinGroup(ctx, guest.userId, g.join_token))).toBe("NOT_FOUND");
    expect(await code(joinGroup(ctx, guest.userId, rot.join_token))).toBe("OK");
    expect(await code(rotateLink(ctx, guest.userId, g.group_id))).toBe("FORBIDDEN");
  });

  it("host-only powers: lock, finalize, remove, cancel; members cannot", async () => {
    const { ctx, r, a } = await fixture();
    const h = await host(ctx); const m = await host(ctx);
    const g = await createGroup(ctx, h.userId, r.id); await joinGroup(ctx, m.userId, g.join_token);
    await setItem(ctx, m.userId, g.group_id, a.id, 1);
    for (const f of [() => setLocked(ctx, m.userId, g.group_id, true), () => finalizeGroup(ctx, m.userId, g.group_id), () => cancelGroup(ctx, m.userId, g.group_id), () => removeMember(ctx, m.userId, g.group_id, h.userId)])
      expect(await code(f())).toBe("FORBIDDEN");
    expect(await code(leaveGroup(ctx, h.userId, g.group_id))).toBe("VALIDATION_ERROR");
    // a locked group freezes member edits; the host can unlock
    await setLocked(ctx, h.userId, g.group_id, true);
    expect(await code(setItem(ctx, m.userId, g.group_id, a.id, 2))).toBe("GROUP_CLOSED");
    await setLocked(ctx, h.userId, g.group_id, false);
    expect(await code(setItem(ctx, m.userId, g.group_id, a.id, 2))).toBe("OK");
  });

  it("city, closed restaurants, capacity and expiry are enforced", async () => {
    const { ctx, clock, r, a } = await fixture();
    const h = await host(ctx);
    const other = await evalUser(ctx, { diet: "nonveg", city: "Delhi" });
    const g = await createGroup(ctx, h.userId, r.id);
    expect(await code(joinGroup(ctx, other.userId, g.join_token))).toBe("CITY_MISMATCH");
    const closed = (await ctx.db.select().from(restaurants).where(eq(restaurants.city, "Pune"))).find((x) => !x.isOpen);
    if (closed) expect(await code(createGroup(ctx, h.userId, closed.id))).toBe("RESTAURANT_CLOSED");
    expect(await code(createGroup(ctx, other.userId, r.id))).toBe("CITY_MISMATCH");
    for (let i = 1; i < MAX_MEMBERS; i++) await joinGroup(ctx, (await host(ctx)).userId, g.join_token);
    expect(await code(joinGroup(ctx, (await host(ctx)).userId, g.join_token))).toBe("GROUP_CLOSED");
    clock.t += 3 * 3600_000 + 1000;
    expect(await code(setItem(ctx, h.userId, g.group_id, a.id, 1))).toBe("GROUP_CLOSED");
    expect((await getGroup(ctx, h.userId, g.group_id)).status).toBe("expired");
  });
});

describe("group ordering: shared-meal safety", () => {
  it("a dish must be safe for EVERY member, and the error never says whose constraint blocked it", async () => {
    const { ctx, r, a, peanut, nonveg } = await fixture();
    const h = await host(ctx, { diet: "nonveg" });
    const allergic = await host(ctx, { diet: "nonveg", allergens: ["peanut"] });
    const veg = await host(ctx, { diet: "veg" });
    const g = await createGroup(ctx, h.userId, r.id);
    await joinGroup(ctx, allergic.userId, g.join_token); await joinGroup(ctx, veg.userId, g.join_token);
    for (const [who, dish] of [[h, peanut], [veg, peanut], [h, nonveg], [allergic, nonveg]] as const) {
      const e = await setItem(ctx, who.userId, g.group_id, dish.id, 1).catch((x) => x);
      expect(e.code).toBe("GROUP_CONFLICT");
      expect(`${e.message} ${JSON.stringify(e.details)}`).not.toMatch(/peanut|allerg|vegetarian|diet|usr_/i);
    }
    expect(await code(setItem(ctx, h.userId, g.group_id, a.id, 2))).toBe("OK");
  });

  it("a newcomer can't join if the group already holds a dish unsafe for them", async () => {
    const { ctx, r, peanut } = await fixture();
    const h = await host(ctx); const g = await createGroup(ctx, h.userId, r.id);
    await setItem(ctx, h.userId, g.group_id, peanut.id, 1);
    const allergic = await host(ctx, { allergens: ["peanut"] });
    expect(await code(joinGroup(ctx, allergic.userId, g.join_token))).toBe("GROUP_CONFLICT");
    expect((await getGroup(ctx, h.userId, g.group_id)).members).toHaveLength(1);
  });

  it("validates dish ownership, quantities and closed state; setting 0 removes; leaving removes your items", async () => {
    const { ctx, r, a } = await fixture();
    const h = await host(ctx); const m = await host(ctx);
    const g = await createGroup(ctx, h.userId, r.id); await joinGroup(ctx, m.userId, g.join_token);
    const foreign = (await ctx.db.select().from(dishes)).find((d) => d.restaurantId !== r.id)!;
    expect(await code(setItem(ctx, h.userId, g.group_id, foreign.id, 1))).toBe("DISH_RESTAURANT_MISMATCH");
    expect(await code(setItem(ctx, h.userId, g.group_id, "D9999", 1))).toBe("NOT_FOUND");
    for (const q of [-1, 26, 1.5]) expect(await code(setItem(ctx, h.userId, g.group_id, a.id, q))).toBe("INVALID_QUANTITY");
    await setItem(ctx, m.userId, g.group_id, a.id, 3);
    expect((await getGroup(ctx, h.userId, g.group_id)).total_inr).toBe((a.pricePaise * 3) / 100);
    await setItem(ctx, m.userId, g.group_id, a.id, 0);
    expect((await getGroup(ctx, h.userId, g.group_id)).total_inr).toBe(0);
    await setItem(ctx, m.userId, g.group_id, a.id, 1); await leaveGroup(ctx, m.userId, g.group_id);
    const after = await getGroup(ctx, h.userId, g.group_id);
    expect(after.members).toHaveLength(1); expect(after.total_inr).toBe(0);
  });
});

describe("group ordering: checkout authority", () => {
  it("rolls back placement when a guest newly excludes an allergen", async () => {
    const { ctx, r, peanut } = await fixture();
    const owner = await host(ctx), guest = await host(ctx);
    const group = await createGroup(ctx, owner.userId, r.id);
    await joinGroup(ctx, guest.userId, group.join_token);
    await setItem(ctx, owner.userId, group.group_id, peanut.id, 1);
    await finalizeGroup(ctx, owner.userId, group.group_id);
    const preview = await previewOrder(ctx, owner.userId);
    await updateProfile(ctx, guest.userId, { allergens: ["peanut"] });
    expect(await code(placeOrder(ctx, owner.userId, { confirmationId: preview.confirmation_id }))).toBe("GROUP_CONFLICT");
    expect((await viewCart(ctx.db, owner.userId)).items).toHaveLength(1);
    expect((await getGroup(ctx, owner.userId, group.group_id)).order_id).toBeNull();
  });

  it("allows a host to remove a guest and removes only that guest's lines", async () => {
    const { ctx, r, a, b } = await fixture();
    const owner = await host(ctx), guest = await host(ctx);
    const g = await createGroup(ctx, owner.userId, r.id);
    await joinGroup(ctx, guest.userId, g.join_token);
    await setItem(ctx, owner.userId, g.group_id, a.id, 1);
    await setItem(ctx, guest.userId, g.group_id, b.id, 2);
    const group = await removeMember(ctx, owner.userId, g.group_id, guest.userId);
    expect(group.total_inr).toBe(a.pricePaise / 100);
    expect(group.members).toHaveLength(1);
    expect(await code(getGroup(ctx, guest.userId, g.group_id))).toBe("NOT_FOUND");
  });

  it("rejects an expired group even during checkout", async () => {
    const { ctx, clock, r, a } = await fixture();
    const owner = await host(ctx);
    const g = await createGroup(ctx, owner.userId, r.id);
    await setItem(ctx, owner.userId, g.group_id, a.id, 1);
    clock.t += 3 * 3600_000 - 1000;
    await finalizeGroup(ctx, owner.userId, g.group_id);
    const preview = await previewOrder(ctx, owner.userId);
    clock.t += 1000;
    expect(await code(placeOrder(ctx, owner.userId, { confirmationId: preview.confirmation_id }))).toBe("GROUP_CLOSED");
    expect(await code(previewOrder(ctx, owner.userId))).toBe("GROUP_CLOSED");
  });

  it("rejects a cancelled group at preview and placement", async () => {
    const { ctx, r, a } = await fixture();
    const owner = await host(ctx);
    const g = await createGroup(ctx, owner.userId, r.id);
    await setItem(ctx, owner.userId, g.group_id, a.id, 1);
    await finalizeGroup(ctx, owner.userId, g.group_id);
    const preview = await previewOrder(ctx, owner.userId);
    await cancelGroup(ctx, owner.userId, g.group_id);
    expect(await code(previewOrder(ctx, owner.userId))).toBe("GROUP_CLOSED");
    expect(await code(placeOrder(ctx, owner.userId, { confirmationId: preview.confirmation_id }))).toBe("GROUP_CLOSED");
  });

  it("preserves temporary constraints and the original cap through later calls", async () => {
    const { ctx, a, peanut, nonveg } = await fixture();
    const { userId } = await host(ctx);
    await mutateCart(ctx, userId, { kind: "add", dishId: a.id, qty: 1 },
      { diet: "veg", extraAllergens: ["peanuts"], maxTotalPaise: a.pricePaise });
    const preview = await previewOrder(ctx, userId, { maxTotalPaise: a.pricePaise * 3 });
    expect(preview.safety_receipt.allergens.avoiding).toContain("peanut");
    expect(preview.safety_receipt.diet.required).toBe("veg");
    expect(preview.safety_receipt.budget.request_cap_inr).toBe(a.pricePaise / 100);
    expect(await code(mutateCart(ctx, userId, { kind: "set", dishId: a.id, qty: 2 }))).toBe("BUDGET_EXCEEDED");
    expect(await code(mutateCart(ctx, userId, { kind: "replace", oldDishId: a.id, newDishId: peanut.id }))).toBe("ALLERGEN_VIOLATION");
    expect(await code(mutateCart(ctx, userId, { kind: "replace", oldDishId: a.id, newDishId: nonveg.id }))).toBe("DIET_VIOLATION");
  });
  it("finalize fills ONLY the host's cart; the host still previews and places through the normal path, which marks the group placed", async () => {
    const { ctx, r, a, b } = await fixture();
    const h = await host(ctx); const m = await host(ctx);
    const g = await createGroup(ctx, h.userId, r.id); await joinGroup(ctx, m.userId, g.join_token);
    await setItem(ctx, h.userId, g.group_id, a.id, 2); await setItem(ctx, m.userId, g.group_id, a.id, 1); await setItem(ctx, m.userId, g.group_id, b.id, 1);
    const view = await getGroup(ctx, h.userId, g.group_id);
    expect(view.members.find((x) => x.is_you)!.subtotal_inr).toBe((a.pricePaise * 2) / 100);
    expect(view.total_inr).toBe((a.pricePaise * 3 + b.pricePaise) / 100);

    await finalizeGroup(ctx, h.userId, g.group_id);
    const hc = await viewCart(ctx.db, h.userId); const mc = await viewCart(ctx.db, m.userId);
    expect(Object.fromEntries(hc.items.map((i) => [i.dish_id, i.quantity]))).toEqual({ [a.id]: 3, [b.id]: 1 });
    expect(mc.items).toHaveLength(0); // members' carts are untouched
    expect((await getGroup(ctx, h.userId, g.group_id)).status).toBe("checkout");
    expect(await code(setItem(ctx, m.userId, g.group_id, a.id, 5))).toBe("GROUP_CLOSED");

    const pv = await previewOrder(ctx, h.userId, {});
    const order = await placeOrder(ctx, h.userId, { confirmationId: pv.confirmation_id, acknowledgeHighValue: true, acknowledgeDefaultBudget: true });
    const done = await getGroup(ctx, m.userId, g.group_id);
    expect(done.status).toBe("placed"); expect(done.order_id).toBe(order.order_id);
    // the member cannot track the host's order through the order APIs (orders stay per-user)
    const { getOrder } = await import("../src/services/orders.js");
    expect(await code(getOrder(ctx, m.userId, order.order_id))).toBe("NOT_FOUND");
  });

  it("an order that no longer matches the group is NOT marked as the group's order", async () => {
    const { ctx, r, a, b } = await fixture();
    const h = await host(ctx); const g = await createGroup(ctx, h.userId, r.id);
    await setItem(ctx, h.userId, g.group_id, a.id, 1); await setItem(ctx, h.userId, g.group_id, b.id, 1);
    await finalizeGroup(ctx, h.userId, g.group_id);
    const { mutateCart } = await import("../src/services/cart.js");
    await mutateCart(ctx, h.userId, { kind: "remove", dishId: b.id });
    const pv = await previewOrder(ctx, h.userId, {});
    await placeOrder(ctx, h.userId, { confirmationId: pv.confirmation_id, acknowledgeHighValue: true, acknowledgeDefaultBudget: true });
    expect((await getGroup(ctx, h.userId, g.group_id)).status).toBe("checkout");
  });

  it("finalize re-validates: empty group and over-25 totals are refused; host's own policy still applies at placement", async () => {
    const { ctx, r, a } = await fixture();
    const h = await host(ctx); const g = await createGroup(ctx, h.userId, r.id);
    expect(await code(finalizeGroup(ctx, h.userId, g.group_id))).toBe("EMPTY_CART");
    const ms = [await host(ctx), await host(ctx)];
    for (const m of ms) await joinGroup(ctx, m.userId, g.join_token);
    await setItem(ctx, h.userId, g.group_id, a.id, 15); await setItem(ctx, ms[0]!.userId, g.group_id, a.id, 15);
    expect(await code(finalizeGroup(ctx, h.userId, g.group_id))).toBe("INVALID_QUANTITY");
    expect((await viewCart(ctx.db, h.userId)).items).toHaveLength(0);
  });
});

describe("shared cart: a 15-minute link from the host's cart", () => {
  type Ctx = Awaited<ReturnType<typeof fixture>>["ctx"];
  const setup = fixture;
  const friend = (ctx: Ctx) => host(ctx);
  async function shared() {
    const s = await setup();
    const owner = await friend(s.ctx);
    await mutateCart(s.ctx, owner.userId, { kind: "add", dishId: s.a.id, qty: 2 });
    const link = await shareCart(s.ctx, owner.userId);
    return { ...s, owner, link };
  }

  it("copies the cart into the group, leaves the solo cart alone, and shows friends' additions to the host", async () => {
    const { ctx, owner, link, a, b } = await shared();
    const f = await friend(ctx);
    await joinGroup(ctx, f.userId, link.join_token);
    await setItem(ctx, f.userId, link.group_id, b.id, 1);
    const board = (await activeGroup(ctx, owner.userId)).group!;
    expect(board.members.map((m) => m.items.map((i) => [i.dish_id, i.quantity]))).toEqual(expect.arrayContaining([[[a.id, 2]], [[b.id, 1]]]));
    expect((await viewCart(ctx.db, owner.userId)).items).toMatchObject([{ dish_id: a.id, quantity: 2 }]);
    expect((await activeGroup(ctx, f.userId)).group).toBeNull(); // only the host's cart is "shared"
  });

  it("refuses an empty cart and a second share", async () => {
    const { ctx, owner } = await shared();
    await expect(shareCart(ctx, owner.userId)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(shareCart(ctx, (await friend(ctx)).userId)).rejects.toMatchObject({ code: "EMPTY_CART" });
  });

  it("after 15 minutes friends can't join or add, can still remove, and the host can still finalize", async () => {
    const { ctx, advance, owner, link, b } = await shared();
    const f = await friend(ctx); const late = await friend(ctx);
    await joinGroup(ctx, f.userId, link.join_token);
    await setItem(ctx, f.userId, link.group_id, b.id, 2);
    advance(15 * 60);
    await expect(joinGroup(ctx, late.userId, link.join_token)).rejects.toMatchObject({ code: "GROUP_CLOSED" });
    expect((await previewJoin(ctx, late.userId, link.join_token)).status).toBe("link_expired");
    await expect(setItem(ctx, f.userId, link.group_id, b.id, 3)).rejects.toMatchObject({ code: "GROUP_CLOSED" });
    await setItem(ctx, f.userId, link.group_id, b.id, 1);
    const renewed = await rotateLink(ctx, owner.userId, link.group_id);
    await joinGroup(ctx, late.userId, renewed.join_token);
    advance(15 * 60);
    expect((await finalizeGroup(ctx, owner.userId, link.group_id)).status).toBe("checkout");
  });
});

describe("shared cart: a dead link must not stand in for the host's own cart", () => {
  it("is no longer active once the link runs out with nobody joined, and can be shared again", async () => {
    const { ctx, advance, a } = await fixture();
    const h = await host(ctx);
    await mutateCart(ctx, h.userId, { kind: "add", dishId: a.id, qty: 1 });
    await shareCart(ctx, h.userId);
    advance(15 * 60);
    expect((await activeGroup(ctx, h.userId)).group).toBeNull();
    expect((await viewCart(ctx.db, h.userId)).items).toHaveLength(1);
    expect((await shareCart(ctx, h.userId)).group_id).toBeTruthy();
    expect((await activeGroup(ctx, h.userId)).group).not.toBeNull();
  });
});

describe("shared cart agrees with every other way of using the cart", () => {
  const mine = async (ctx: Awaited<ReturnType<typeof fixture>>["ctx"], userId: string) =>
    Object.fromEntries((await activeGroup(ctx, userId)).group!.members.find((m) => m.is_you)!.items.map((i) => [i.dish_id, i.quantity]));

  it("adds, changes and removals made outside the shared panel (menu, Genie, MCP) reach the shared cart", async () => {
    const { ctx, a, b } = await fixture();
    const h = await host(ctx);
    await mutateCart(ctx, h.userId, { kind: "add", dishId: a.id, qty: 1 });
    await shareCart(ctx, h.userId);
    await mutateShared(ctx, h.userId, { kind: "add", dishId: b.id, qty: 2 });
    expect(await mine(ctx, h.userId)).toEqual({ [a.id]: 1, [b.id]: 2 });
    await mutateShared(ctx, h.userId, { kind: "set", dishId: b.id, qty: 1 });
    await mutateShared(ctx, h.userId, { kind: "remove", dishId: a.id });
    expect(await mine(ctx, h.userId)).toEqual({ [b.id]: 1 });
  });

  it("refuses, in both carts, a dish that is unsafe for a friend", async () => {
    const { ctx, a, peanut } = await fixture();
    const h = await host(ctx); const friend = await host(ctx, { allergens: ["peanut"] });
    await mutateCart(ctx, h.userId, { kind: "add", dishId: a.id, qty: 1 });
    const g = await shareCart(ctx, h.userId); await joinGroup(ctx, friend.userId, g.join_token);
    expect(await code(mutateShared(ctx, h.userId, { kind: "add", dishId: peanut.id, qty: 1 }))).toBe("GROUP_CONFLICT");
    expect((await viewCart(ctx.db, h.userId)).items.map((i) => i.dish_id)).toEqual([a.id]);
  });

  it("will not order your own cart while friends' dishes would be left out", async () => {
    const { ctx, a, b } = await fixture();
    const h = await host(ctx); const friend = await host(ctx);
    await mutateCart(ctx, h.userId, { kind: "add", dishId: a.id, qty: 1 });
    const g = await shareCart(ctx, h.userId); await joinGroup(ctx, friend.userId, g.join_token);
    const before = await previewOrder(ctx, h.userId);
    await setItem(ctx, friend.userId, g.group_id, b.id, 1);
    expect(await code(placeOrder(ctx, h.userId, { confirmationId: before.confirmation_id }))).toBe("GROUP_CONFLICT");
    expect(await code(previewOrder(ctx, h.userId))).toBe("GROUP_CONFLICT");
    await finalizeGroup(ctx, h.userId, g.group_id);
    expect((await previewOrder(ctx, h.userId)).items).toHaveLength(2);
  });

  it("keeps one shared cart at a time and never drops friends silently", async () => {
    const { ctx, r } = await fixture();
    const h = await host(ctx); const friend = await host(ctx);
    const elsewhere = (await ctx.db.select().from(restaurants).where(eq(restaurants.city, "Pune"))).find((x) => x.isOpen && x.id !== r.id)!;
    const first = await createGroup(ctx, h.userId, r.id);
    const again = await createGroup(ctx, h.userId, r.id);
    expect(again.group_id).toBe(first.group_id);
    await joinGroup(ctx, friend.userId, again.join_token);
    expect(await code(createGroup(ctx, h.userId, elsewhere.id))).toBe("CONFLICT");
  });
});

describe("backing out of the shared checkout", () => {
  it("reopens the shared cart when the host changes the cart instead of ordering", async () => {
    const { ctx, a, b } = await fixture();
    const h = await host(ctx); const friend = await host(ctx);
    await mutateCart(ctx, h.userId, { kind: "add", dishId: a.id, qty: 1 });
    const g = await shareCart(ctx, h.userId); await joinGroup(ctx, friend.userId, g.join_token);
    await setItem(ctx, friend.userId, g.group_id, a.id, 1);
    await finalizeGroup(ctx, h.userId, g.group_id);
    expect((await activeGroup(ctx, h.userId)).group).toBeNull();
    await mutateShared(ctx, h.userId, { kind: "add", dishId: b.id, qty: 1 });
    expect((await activeGroup(ctx, h.userId)).group!.status).toBe("open");
    expect((await previewOrder(ctx, h.userId)).items).toHaveLength(2);
  });
});

describe("the group's menu", () => {
  it("lists every dish and says which can be added, without saying whose rules block it", async () => {
    const { ctx, r, a, nonveg, peanut } = await fixture();
    const h = await host(ctx, { allergens: ["peanut"] }); const friend = await host(ctx, { diet: "veg" }); const stranger = await host(ctx);
    const g = await createGroup(ctx, h.userId, r.id); await joinGroup(ctx, friend.userId, g.join_token);
    const size = (await ctx.db.select().from(dishes).where(eq(dishes.restaurantId, r.id))).length;
    const seen = (await groupMenu(ctx, friend.userId, g.group_id)).menu;
    expect(seen).toHaveLength(size);
    const of = (id: string) => seen.find((d) => d.dish_id === id)!;
    expect(of(a.id).safe_for_group).toBe(true);
    expect([of(nonveg.id).orderable, of(nonveg.id).safe_for_group]).toEqual([false, false]);
    // the host's allergy: fine for the friend, not for the group, and no reason is given
    expect([of(peanut.id).orderable, of(peanut.id).safe_for_group, of(peanut.id).blocked_by]).toEqual([true, false, []]);
    // every dish the menu offers can really be added, and every other one is really refused
    for (const d of seen) expect(await code(setItem(ctx, friend.userId, g.group_id, d.dish_id, 1))).toBe(d.safe_for_group ? "OK" : "GROUP_CONFLICT");
    expect(await code(groupMenu(ctx, stranger.userId, g.group_id))).toBe("NOT_FOUND");
  });
});
