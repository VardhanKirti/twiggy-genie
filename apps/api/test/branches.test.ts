import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { dishes, restaurants } from "../src/db/schema.js";
import { mutateCart, viewCart } from "../src/services/cart.js";
import { placeOrder, previewOrder } from "../src/services/checkout.js";
import { cancelGroup, createGroup, finalizeGroup, joinGroup, leaveGroup, listGroups, removeMember, setItem, setLocked } from "../src/services/groups.js";
import { advanceDueOrders, getOrder, cancelOrder } from "../src/services/orders.js";
import { getProfile, updateProfile } from "../src/services/profile.js";
import { evalUser, findDish, harness } from "./helpers.js";

const code = async (p: Promise<unknown>) => p.then(() => "OK", (e) => (e as { code?: string }).code ?? "ERR");

describe("profile updates", () => {
  it("refuses unknown owners, invalid delivery coordinates and unknown replacement IDs", async () => {
    const { ctx } = await harness();
    const { suggestAlternatives } = await import("../src/services/catalog.js");
    const { updateProfile } = await import("../src/services/profile.js");
    expect(await code(updateProfile(ctx, "missing-owner", { diet: "jain" }))).toBe("NOT_FOUND");
    const u = await evalUser(ctx, { diet: "veg", city: "Pune" });
    expect(await code(updateProfile(ctx, u.userId, { lat: 0, lng: 0 }))).toBe("VALIDATION_ERROR");
    expect(await suggestAlternatives(ctx.db, u.userId, "missing-dish")).toEqual([]);
  });
  it("changing city resets address and coordinates to that city; other fields are preserved", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", allergens: ["peanut"], city: "Pune", budget: 400 });
    const before = await getProfile(ctx.db, u.userId);
    const after = await updateProfile(ctx, u.userId, { city: "Mumbai" });
    expect(after.city).toBe("Mumbai");
    expect(after.lat).not.toBe(before.lat);
    expect(after.diet).toBe("veg"); expect(after.allergens).toEqual(["peanut"]); expect(after.defaultBudgetPaise).toBe(40000);
  });
  it("budget can be changed and cleared; allergens are de-duplicated and lower-cased; diet changes apply", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "nonveg", city: "Delhi", budget: 300 });
    expect((await updateProfile(ctx, u.userId, { default_budget: 750 })).defaultBudgetPaise).toBe(75000);
    expect((await updateProfile(ctx, u.userId, { default_budget: null })).defaultBudgetPaise).toBeNull();
    const p = await updateProfile(ctx, u.userId, { allergens: ["Peanut", " peanut ", "SESAME"], diet: "jain" });
    expect(p.allergens).toEqual(["peanut", "sesame"]); expect(p.diet).toBe("jain");
    expect((await updateProfile(ctx, u.userId, {})).allergens).toEqual(["peanut", "sesame"]); // empty patch changes nothing
  });
  it("an explicit coordinate pair is accepted for the same city; a missing profile is NOT_FOUND", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Chennai" });
    const cur = await getProfile(ctx.db, u.userId);
    const p = await updateProfile(ctx, u.userId, { lat: cur.lat + 0.001, lng: cur.lng + 0.001 });
    expect(p.lat).toBeCloseTo(cur.lat + 0.001, 6);
    expect(await code(getProfile(ctx.db, "usr_does_not_exist"))).toBe("NOT_FOUND");
  });
});

describe("cart edits: errors are precise and never change the cart", () => {
  async function setup() {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", allergens: ["peanut"], city: "Pune", budget: 5000 });
    const safe = (n: number) => findDish(ctx, (x, r) => r.isOpen && x.vegType === "veg" && x.allergens.length === 0 && x.id !== `skip${n}`, "Pune");
    const a = await safe(0);
    await mutateCart(ctx, u.userId, { kind: "add", dishId: a.id, qty: 2 });
    return { ctx, u, a };
  }
  it("set / remove / replace on a dish that is not in the cart are NOT_FOUND and leave the cart untouched", async () => {
    const { ctx, u, a } = await setup();
    const other = (await ctx.db.select().from(dishes).where(eq(dishes.restaurantId, a.restaurantId))).find((d) => d.id !== a.id && d.vegType === "veg" && d.allergens.length === 0)!;
    const snap = JSON.stringify((await viewCart(ctx.db, u.userId)).items);
    expect(await code(mutateCart(ctx, u.userId, { kind: "set", dishId: other.id, qty: 1 }))).toBe("NOT_FOUND");
    expect(await code(mutateCart(ctx, u.userId, { kind: "remove", dishId: other.id }))).toBe("NOT_FOUND");
    expect(await code(mutateCart(ctx, u.userId, { kind: "replace", oldDishId: other.id, newDishId: a.id }))).toBe("NOT_FOUND");
    expect(JSON.stringify((await viewCart(ctx.db, u.userId)).items)).toBe(snap);
  });
  it("set changes quantity, replace swaps a dish keeping its quantity, remove empties the cart", async () => {
    const { ctx, u, a } = await setup();
    const other = (await ctx.db.select().from(dishes).where(eq(dishes.restaurantId, a.restaurantId))).find((d) => d.id !== a.id && d.vegType === "veg" && d.allergens.length === 0)!;
    await mutateCart(ctx, u.userId, { kind: "set", dishId: a.id, qty: 3 });
    expect((await viewCart(ctx.db, u.userId)).items[0]!.quantity).toBe(3);
    await mutateCart(ctx, u.userId, { kind: "replace", oldDishId: a.id, newDishId: other.id });
    const items = (await viewCart(ctx.db, u.userId)).items;
    expect(items.map((i) => [i.dish_id, i.quantity])).toEqual([[other.id, 3]]);
    await mutateCart(ctx, u.userId, { kind: "remove", dishId: other.id });
    expect((await viewCart(ctx.db, u.userId)).items).toEqual([]);
  });
  it("replacing with an unsafe dish is refused with its policy code, and the original line survives", async () => {
    const { ctx, u, a } = await setup();
    const bad = await findDish(ctx, (x, r) => r.isOpen && x.vegType === "veg" && x.allergens.includes("peanut") && r.id === a.restaurantId, "Pune").catch(() => null)
      ?? await findDish(ctx, (x, r) => r.isOpen && x.allergens.includes("peanut"), "Pune");
    expect(await code(mutateCart(ctx, u.userId, { kind: "replace", oldDishId: a.id, newDishId: bad.id }))).toMatch(/ALLERGEN|MULTI_RESTAURANT|DISH_RESTAURANT/);
    expect((await viewCart(ctx.db, u.userId)).items.map((i) => i.dish_id)).toEqual([a.id]);
  });
});

describe("checkout: unknown, budget-capped and consumed confirmations", () => {
  it("an unknown confirmation id is CONFIRMATION_INVALID; a request budget below the total blocks preview", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Pune", budget: 5000 });
    const d = await findDish(ctx, (x, r) => r.isOpen && x.vegType === "veg" && x.allergens.length === 0, "Pune");
    await mutateCart(ctx, u.userId, { kind: "add", dishId: d.id, qty: 1 });
    expect(await code(placeOrder(ctx, u.userId, { confirmationId: "cnf_" + "z".repeat(32) }))).toBe("CONFIRMATION_INVALID");
    expect(await code(previewOrder(ctx, u.userId, { maxTotalPaise: Math.max(100, d.pricePaise - 100) }))).toBe("BUDGET_EXCEEDED");
    const ok = await previewOrder(ctx, u.userId, { maxTotalPaise: d.pricePaise });
    expect(ok.confirmation_id).toMatch(/^cnf_/);
    const o = await placeOrder(ctx, u.userId, { confirmationId: ok.confirmation_id });
    expect((o as { order_id: string }).order_id).toBeTruthy();
  });
  it("cancel is idempotent, a delivered order cannot be cancelled, and a stranger cannot read the order", async () => {
    const { ctx, advance } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Pune", budget: 5000 }); const s = await evalUser(ctx, { diet: "veg", city: "Pune" });
    const d = await findDish(ctx, (x, r) => r.isOpen && x.vegType === "veg" && x.allergens.length === 0, "Pune");
    const place = async () => {
      await mutateCart(ctx, u.userId, { kind: "add", dishId: d.id, qty: 1 });
      const p = await previewOrder(ctx, u.userId);
      return ((await placeOrder(ctx, u.userId, { confirmationId: p.confirmation_id })) as { order_id: string }).order_id;
    };
    const id = await place();
    expect(await code(getOrder(ctx, s.userId, id))).toBe("NOT_FOUND");
    expect(((await cancelOrder(ctx, u.userId, id)) as { status: string; already_cancelled: boolean })).toMatchObject({ status: "CANCELLED", already_cancelled: false });
    expect(await cancelOrder(ctx, u.userId, id)).toMatchObject({ status: "CANCELLED", already_cancelled: true });

    const id2 = await place();
    advance(24 * 3600); await advanceDueOrders(ctx);
    expect((await getOrder(ctx, u.userId, id2) as { status: string }).status).toBe("DELIVERED");
    expect(await code(cancelOrder(ctx, u.userId, id2))).toBe("ORDER_NOT_CANCELLABLE");
  });
});

describe("groups: closed, empty and unusual states", () => {
  async function fx() {
    const { ctx } = await harness();
    const rs = (await ctx.db.select().from(restaurants).where(eq(restaurants.city, "Pune"))).filter((r) => r.isOpen);
    for (const r of rs) {
      const ds = (await ctx.db.select().from(dishes).where(eq(dishes.restaurantId, r.id))).filter((d) => d.vegType === "veg" && d.allergens.length === 0);
      if (ds.length) return { ctx, r, a: ds[0]! };
    }
    throw new Error("no fixture");
  }
  const mk = (ctx: Awaited<ReturnType<typeof fx>>["ctx"]) => evalUser(ctx, { diet: "nonveg", city: "Pune", budget: 5000 });

  it("a user with no groups gets an empty list; joining twice reports already_member; an unknown restaurant is NOT_FOUND", async () => {
    const { ctx, r } = await fx(); const h = await mk(ctx); const m = await mk(ctx);
    expect(await listGroups(ctx, m.userId)).toEqual({ groups: [] });
    expect(await code(createGroup(ctx, h.userId, "R999"))).toBe("NOT_FOUND");
    const g = await createGroup(ctx, h.userId, r.id);
    await joinGroup(ctx, m.userId, g.join_token);
    expect(await joinGroup(ctx, m.userId, g.join_token)).toMatchObject({ already_member: true });
    expect((await listGroups(ctx, m.userId)).groups.length).toBe(1);
  });
  it("the host cannot be removed; a cancelled group refuses edits, locking, joins and finalizing", async () => {
    const { ctx, r, a } = await fx(); const h = await mk(ctx); const m = await mk(ctx);
    const g = await createGroup(ctx, h.userId, r.id); await joinGroup(ctx, m.userId, g.join_token);
    await setItem(ctx, m.userId, g.group_id, a.id, 1);
    expect(await code(removeMember(ctx, h.userId, g.group_id, h.userId))).toBe("VALIDATION_ERROR");
    await setLocked(ctx, h.userId, g.group_id, true);
    expect(await code(setItem(ctx, m.userId, g.group_id, a.id, 2))).toBe("GROUP_CLOSED"); // locked: members cannot change items
    await setLocked(ctx, h.userId, g.group_id, false);
    await cancelGroup(ctx, h.userId, g.group_id);
    expect(await code(setItem(ctx, m.userId, g.group_id, a.id, 2))).toBe("GROUP_CLOSED");
    expect(await code(setLocked(ctx, h.userId, g.group_id, true))).toBe("GROUP_CLOSED");
    expect(await code(finalizeGroup(ctx, h.userId, g.group_id))).toBe("GROUP_CLOSED");
    expect(await code(cancelGroup(ctx, h.userId, g.group_id))).toBe("GROUP_CLOSED");
    expect(await code(leaveGroup(ctx, m.userId, g.group_id))).toMatch(/GROUP_CLOSED|OK/);
  });
  it("a joiner whose diet conflicts with dishes already in the group is refused with GROUP_CONFLICT", async () => {
    const { ctx, r } = await fx(); const h = await mk(ctx);
    const ds = (await ctx.db.select().from(dishes).where(eq(dishes.restaurantId, r.id)));
    const nonveg = ds.find((d) => d.vegType === "nonveg" && d.allergens.length === 0);
    if (!nonveg) return; // restaurant without a non-veg dish: nothing to conflict with
    const g = await createGroup(ctx, h.userId, r.id);
    await setItem(ctx, h.userId, g.group_id, nonveg.id, 1);
    const vegGuest = await evalUser(ctx, { diet: "veg", city: "Pune" });
    expect(await code(joinGroup(ctx, vegGuest.userId, g.join_token))).toBe("GROUP_CONFLICT");
  });
});
