import { describe, expect, it } from "vitest";
import { mutateCart } from "../src/services/cart.js";
import { placeOrder, previewOrder } from "../src/services/checkout.js";
import { cancelOrder } from "../src/services/orders.js";
import { getPreferences, resetPreferences, updatePreferences } from "../src/services/preferences.js";
import { evalUser, findDish, harness } from "./helpers.js";

async function order(ctx: Awaited<ReturnType<typeof harness>>["ctx"], uid: string, dishId: string, qty = 1) {
  await mutateCart(ctx, uid, { kind: "add", dishId, qty });
  const pv = await previewOrder(ctx, uid, {});
  return placeOrder(ctx, uid, { confirmationId: pv.confirmation_id, acknowledgeHighValue: true, acknowledgeDefaultBudget: true });
}

describe("G2 preference memory", () => {
  it("never invents history: a new user has nothing inferred", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", city: "Pune" });
    const p = await getPreferences(ctx, u.userId);
    expect(p.inferred).toMatchObject({ based_on_orders: 0, top_cuisines: [], usual_dishes: [], typical_spice: null, average_order_inr: null });
    expect(p.explicit).toEqual({ favorite_cuisines: [], avoid_cuisines: [], spice_preference: null });
  });

  it("infers only from real, non-cancelled orders", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "nonveg", city: "Pune" });
    const d = await findDish(ctx, (x, r) => r.isOpen && x.allergens.length === 0 && x.pricePaise < 40000, "Pune");
    await order(ctx, u.userId, d.id, 2);
    const second = await order(ctx, u.userId, d.id, 1);
    let p = await getPreferences(ctx, u.userId);
    expect(p.inferred!.based_on_orders).toBe(2);
    expect(p.inferred!.usual_dishes[0]).toMatchObject({ dish_id: d.id, times: 3 });
    expect(p.inferred!.top_cuisines[0]!.orders).toBe(2);
    expect(p.inferred!.typical_spice).toBe(d.spiceLevel);
    await cancelOrder(ctx, u.userId, second.order_id);
    p = await getPreferences(ctx, u.userId);
    expect(p.inferred!.based_on_orders).toBe(1);
    expect(p.inferred!.usual_dishes[0]!.times).toBe(2);
  });

  it("is isolated per user and can be switched off; explicit controls persist and reset", async () => {
    const { ctx } = await harness();
    const a = await evalUser(ctx, { diet: "nonveg", city: "Delhi" }); const b = await evalUser(ctx, { diet: "nonveg", city: "Delhi" });
    const d = await findDish(ctx, (x, r) => r.isOpen && x.allergens.length === 0 && x.pricePaise < 40000, "Delhi");
    await order(ctx, a.userId, d.id);
    expect((await getPreferences(ctx, b.userId)).inferred!.based_on_orders).toBe(0);
    const off = await updatePreferences(ctx, a.userId, { inference_enabled: false, favorite_cuisines: ["North Indian"], spice_preference: 2 });
    expect(off.inferred).toBeNull();
    expect(off.explicit).toEqual({ favorite_cuisines: ["North Indian"], avoid_cuisines: [], spice_preference: 2 });
    const reset = await resetPreferences(ctx, a.userId);
    expect(reset.explicit.favorite_cuisines).toEqual([]);
    expect(reset.inferred!.based_on_orders).toBe(1); // order history is not preference data and is untouched
  });

  it("explicit preferences cannot touch safety constraints (schema is strict)", async () => {
    const { PreferencePatch } = await import("../src/services/preferences.js");
    expect(() => PreferencePatch.parse({ diet: "nonveg" })).toThrow();
    expect(() => PreferencePatch.parse({ allergens: [] })).toThrow();
  });
});
