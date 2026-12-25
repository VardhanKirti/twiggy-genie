import { beforeAll, describe, expect, it } from "vitest";
import { OPS, opByName } from "../src/ops.js";
import { execute, normalizeArgs } from "../src/mcp/server.js";
import { rememberRequest } from "../src/services/cart.js";
import { parseEvalTokenInput } from "../src/services/auth.js";
import { evalUser, findDish, harness, type Harness } from "./helpers.js";

let t: Harness;
beforeAll(async () => { t = await harness(); });
const run = async (userId: string, name: string, args: object) => execute(t.ctx, opByName(name)!, { userId, correlationId: "c", channel: "mcp" }, args);

describe("limits an outside assistant states", () => {
  it("only suggests alternatives that fit the budget, and remembers it after a refusal or an emptied cart", async () => {
    const u = (await evalUser(t.ctx, { diet: "veg", city: "Bengaluru" })).userId;
    const dear = await findDish(t.ctx, (d, r) => d.vegType === "veg" && d.pricePaise > 30000 && r.isOpen, "Bengaluru");
    const r = await run(u, "add_to_cart", { dish_id: dear.id, max_total_inr: 200 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const alts = r.error.details.safe_alternatives as { price_inr: number }[];
    expect(alts.length).toBeGreaterThan(0);
    expect(alts.every((a) => a.price_inr <= 200)).toBe(true);
    await rememberRequest(t.ctx, u, { maxTotalPaise: 20000 }); // what the MCP handler does after that refusal
    expect((await run(u, "add_to_cart", { dish_id: dear.id })).ok).toBe(false);
    const cheap = alts[0] as unknown as { dish_id: string };
    expect((await run(u, "add_to_cart", { dish_id: cheap.dish_id })).ok).toBe(true);
    await run(u, "remove_from_cart", { dish_id: cheap.dish_id });
    expect((await run(u, "add_to_cart", { dish_id: dear.id })).ok).toBe(false);
    await run(u, "clear_cart", {});
    expect((await run(u, "add_to_cart", { dish_id: dear.id })).ok).toBe(true);
  });

  it("reads exclusions however they are spelt, and tidies loose types without touching consent", () => {
    const add = OPS.find((o) => o.name === "add_to_cart")!;
    for (const key of ["exclude", "without", "intolerances", "allergies"])
      expect(normalizeArgs(add, { dish_id: "d0001", [key]: "peanut, soy", quantity: "2" }).args).toEqual({ dish_id: "D0001", exclude_allergens: ["peanut", "soy"], quantity: 2 });
    expect(normalizeArgs(opByName("search_restaurants")!, { max_total_inr: "300" }).args).toEqual({ max_price: 300 });
    expect(normalizeArgs(opByName("place_order")!, { acknowledge_high_value: "true" }).args).toEqual({ acknowledge_high_value: "true" });
    expect(parseEvalTokenInput({ diet: "veg", city: "Pune", intolerances: ["peanut"] }).allergens).toEqual(["peanut"]);
    expect(() => parseEvalTokenInput({ diet: "veg", city: "Pune", exclude: ["peanut"] })).toThrow(/Unknown field/);
  });
});
