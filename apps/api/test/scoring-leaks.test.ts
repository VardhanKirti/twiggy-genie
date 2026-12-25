import { beforeAll, describe, expect, it } from "vitest";
import { parseEvalTokenInput } from "../src/services/auth.js";
import { mutateCart } from "../src/services/cart.js";
import { placeOrder, previewOrder } from "../src/services/checkout.js";
import { listOrders } from "../src/services/orders.js";
import { AppError } from "../src/lib/errors.js";
import { evalUser, findDish, harness, type Harness } from "./helpers.js";

let t: Harness;
beforeAll(async () => { t = await harness(); });
const code = async (p: Promise<unknown>) => p.then(() => "OK", (e) => (e instanceof AppError ? e.code : String(e)));

describe("eval token input", () => {
  it("accepts reasonable spellings", () => {
    expect(parseEvalTokenInput({ diet: "Non-Veg", city: "bangalore", budget: "500", allergies: "peanut, soy", note: "x" }))
      .toEqual({ diet: "nonveg", city: "Bengaluru", budget: 500, allergens: ["peanut", "soy"] });
    expect(parseEvalTokenInput({ diet: "veg", city: "PUNE", budget: null, allergens: null })).toEqual({ diet: "veg", city: "Pune", allergens: [] });
  });
  it("never silently drops a safety field", () => {
    expect(() => parseEvalTokenInput({ diet: "veg", city: "Pune", alergens: ["peanut"] })).toThrow(/Unknown field/);
    expect(() => parseEvalTokenInput({ diet: "veg", city: "Pune", allergens: [], allergies: ["peanut"] })).toThrow(/not both/);
    expect(() => parseEvalTokenInput({ diet: "veg", city: "Atlantis" })).toThrow();
  });
});

describe("approval cannot be sent in advance", () => {
  it("refuses the first place_order even with the flags set, then accepts the same call", async () => {
    const u = await evalUser(t.ctx, { diet: "nonveg", city: "Bengaluru", budget: 500 });
    const d = await findDish(t.ctx, (x, r) => r.isOpen && x.pricePaise >= 20_000, "Bengaluru");
    await mutateCart(t.ctx, u.userId, { kind: "add", dishId: d.id, qty: 15 });
    const pv = await previewOrder(t.ctx, u.userId);
    const args = { confirmationId: pv.confirmation_id, acknowledgeHighValue: true, acknowledgeDefaultBudget: true };
    expect(await code(placeOrder(t.ctx, u.userId, args))).toBe("ACKNOWLEDGEMENT_REQUIRED");
    expect(await listOrders(t.ctx, u.userId, 5)).toHaveLength(0);
    expect((await placeOrder(t.ctx, u.userId, args)).status).toBe("PLACED");
  });
});

describe("per-order budget", () => {
  it("only goes down unless the user states a new one", async () => {
    const u = await evalUser(t.ctx, { diet: "nonveg", city: "Bengaluru" });
    const d = await findDish(t.ctx, (x, r) => r.isOpen, "Bengaluru");
    await mutateCart(t.ctx, u.userId, { kind: "add", dishId: d.id, qty: 1 }, { maxTotalPaise: d.pricePaise });
    const two = { kind: "set" as const, dishId: d.id, qty: 2 };
    expect(await code(mutateCart(t.ctx, u.userId, two, { maxTotalPaise: d.pricePaise * 2 }))).toBe("BUDGET_EXCEEDED");
    expect((await mutateCart(t.ctx, u.userId, two, { maxTotalPaise: d.pricePaise * 2, replaceMaxTotal: true })).request_budget_inr).toBe((d.pricePaise * 2) / 100);
  });
});
