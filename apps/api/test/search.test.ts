import { beforeAll, describe, expect, it } from "vitest";
import { queryTokens, searchRestaurants } from "../src/services/catalog.js";
import { evalUser, harness, type Harness } from "./helpers.js";


let t: Harness; let uid: string;
beforeAll(async () => { t = await harness(); uid = (await evalUser(t.ctx, { diet: "nonveg", city: "Mumbai" })).userId; });
const names = async (p: Parameters<typeof searchRestaurants>[2]) => (await searchRestaurants(t.ctx.db, uid, { limit: 20, dishes_per_restaurant: 10, ...p })).results.flatMap((r) => r.dishes);

describe("search spelling and ordering", () => {
  it("reads common spellings as the word on the menu", async () => {
    expect(queryTokens("chiken biriyani", [])).toEqual(["chicken", "biryani"]);
    for (const [typed, menu] of [["biriyani", /biryani/i], ["panner", /paneer/i], ["idly", /idli/i]] as const) {
      const hits = await names({ query: typed });
      expect(hits.length, typed).toBeGreaterThan(0);
      expect(hits.every((d) => menu.test(d.name)), typed).toBe(true);
    }
  });
  it("orders by price, speed or rating when asked", async () => {
    const first = async (p: Parameters<typeof searchRestaurants>[2]) => (await searchRestaurants(t.ctx.db, uid, p)).results[0]!.dishes[0]!;
    const all = await searchRestaurants(t.ctx.db, uid, { query: "biryani", limit: 20, dishes_per_restaurant: 10 });
    const everything = all.results.flatMap((r) => r.dishes);
    const cheap = await first({ query: "cheapest biryani" });
    expect(cheap.price_inr).toBeLessThanOrEqual(Math.min(...everything.map((d) => d.price_inr)));
    expect((await first({ query: "biryani", sort_by: "fastest" })).eta_minutes!).toBeLessThanOrEqual(Math.min(...everything.map((d) => d.eta_minutes!)));
    expect((await first({ query: "biryani", sort_by: "top_rated" })).rating).toBeGreaterThanOrEqual(Math.max(...everything.map((d) => d.rating)));
  });
});

describe("natural language constraints", () => {
  it("honours both allergens in a coordinated allergy phrase", async () => {
    const result = await searchRestaurants(t.ctx.db, uid, { query: "peanut and dairy allergy", limit: 20 });
    expect(result.applied_constraints.allergens).toEqual(expect.arrayContaining(["peanut", "dairy"]));
    const dishes = result.results.flatMap(r => r.dishes);
    expect(dishes.length).toBeGreaterThan(0);
    expect(dishes.every(d => !d.allergens.includes("dairy") && !d.allergens.includes("peanut"))).toBe(true);
  });

  it("does not confuse exclusions with dish prefixes or drop allergy restrictions", async () => {
    expect(queryTokens("something spicy no peanuts", [])).toEqual([]);
    expect(queryTokens("paneer without onion", [])).toEqual(["paneer"]);
    const q = "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian.";
    expect(queryTokens(q, [])).toEqual([]);
    const hits = await names({ query: q });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every(d => d.veg_type === "veg" && !d.allergens.includes("peanut") && d.spice_level >= 3 && d.price_inr <= 300 && d.eta_minutes! <= 30)).toBe(true);
    const unknown = await searchRestaurants(t.ctx.db, uid, { query: "paneer without onion" });
    expect(unknown.applied_constraints.unrecognised_allergens).toContain("onion");
    expect(unknown.results).toEqual([]);
  });
});

describe("search honesty", () => {
  it("applies veg, non veg and a spoken price, and says when no dish has that name", async () => {
    const veg = await names({ query: "veg biryani" });
    expect(veg.length).toBeGreaterThan(0);
    expect(veg.every((d) => d.veg_type === "veg")).toBe(true);
    expect((await names({ query: "non veg biryani" })).every((d) => d.veg_type !== "veg")).toBe(true);
    expect((await names({ query: "biryani under 300 for two" })).every((d) => d.price_inr <= 300 && /biryani/i.test(d.name))).toBe(true);
    const bengaluru = (await evalUser(t.ctx, { diet: "nonveg", city: "Bengaluru" })).userId;
    expect((await searchRestaurants(t.ctx.db, bengaluru, { query: "sweets" })).results.length).toBeGreaterThan(0);
    const none = await searchRestaurants(t.ctx.db, bengaluru, { query: "biryani" });
    expect(none.note).toMatch(/No dish you can order is named "biryani"/);
  });
});

describe("smallest change", () => {
  it("names the nearest option per preference and never relaxes allergies or diet", async () => {
    const u = (await evalUser(t.ctx, { diet: "veg", allergens: ["peanut", "dairy"], city: "Pune" })).userId;
    const r = await searchRestaurants(t.ctx.db, u, { max_price_inr: 1, min_rating: 1 });
    expect(r.results).toEqual([]);
    expect(r.filtered_out.OVER_PRICE).toBeGreaterThan(0);
    expect(r.closest_options).toHaveLength(1);
    const [c] = r.closest_options!;
    expect(c!.change).toBe(`raise the price limit to ₹${c!.dish.price_inr}`);
    expect(c!.dish.veg_type).toBe("veg");
    expect(c!.dish.allergens.filter((a) => a === "peanut" || a === "dairy")).toEqual([]);
    const all = await searchRestaurants(t.ctx.db, u, { limit: 20, dishes_per_restaurant: 10, sort_by: "cheapest" });
    expect(c!.dish.price_inr).toBe(all.results[0]!.dishes[0]!.price_inr);
  });
});

describe("times are not prices", () => {
  it("reads minutes as delivery time and keeps restaurant words", async () => {
    expect(queryTokens("biryani under 30 minutes", [])).toEqual(["biryani"]);
    expect(queryTokens("dosa within 45 min", [])).toEqual(["dosa"]);
    expect(queryTokens("sandwiches from sweet corner", [])).toEqual(["sandwich", "sweet", "corner"]);
    const fast = await names({ query: "biryani under 120 minutes" });
    expect(fast.length).toBeGreaterThan(0);
    expect(fast.every((d) => d.eta_minutes! <= 120 && d.price_inr > 30)).toBe(true);
  });
});
