import { beforeAll, describe, expect, it } from "vitest";
import { searchRestaurants } from "../src/services/catalog.js";
import { evalUser, harness, type Harness } from "./helpers.js";

let t: Harness;
beforeAll(async () => { t = await harness(); });
const names = async (query: string, extra: Record<string, unknown> = {}, city: "Bengaluru" | "Chennai" = "Bengaluru") => {
  const u = await evalUser(t.ctx, { diet: "veg", city });
  const r = await searchRestaurants(t.h.db, u.userId, { query, limit: 20, ...extra });
  return { dishes: r.results.flatMap((x) => x.dishes.map((d) => d.name)), r };
};

describe("a dish word means the dish", () => {
  it("never offers another dish because the restaurant is named after the word", async () => {
    for (const maxPrice of [undefined, 300, 130]) {
      const { dishes } = await names("vegetarian biryani", maxPrice ? { max_price_inr: maxPrice } : {});
      for (const d of dishes) expect(d.toLowerCase()).toContain("biryani");
    }
  });
  it("offers what would have to change when no such dish fits", async () => {
    const { r } = await names("biryani", { max_price_inr: 40 }, "Chennai");
    expect(r.results).toEqual([]);
    for (const c of r.closest_options ?? []) expect(c.dish.name.toLowerCase()).toContain("biryani");
    expect(r.closest_options?.length).toBeGreaterThan(0);
  });
  it("reads \"vegetable biryani\" as the Veg biryani on the menu", async () => {
    const { dishes } = await names("vegetable biryani", {}, "Chennai");
    expect(dishes.length).toBeGreaterThan(0);
  });
});

describe("query words match whole word starts", () => {
  it("\"tea\" never matches steamed dishes", async () => {
    const { dishes } = await names("tea", {}, "Chennai");
    for (const d of dishes) expect(d).not.toMatch(/steam/i);
  });
});

describe("a dish name run together", () => {
  it("finds the same dishes as the spaced spelling, for any dish", async () => {
    for (const [joined, spaced] of [["vadapav", "vada pav"], ["panipuri", "pani puri"], ["friedrice", "fried rice"], ["masaladosas", "masala dosa"]] as const) {
      const want = (await names(spaced)).dishes;
      expect(want.length, spaced).toBeGreaterThan(0);
      expect((await names(joined)).dishes, joined).toEqual(want);
    }
  });
});
