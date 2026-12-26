import { describe, expect, it } from "vitest";
import {
  DIETS, evaluateCart, evaluateDish, mergeConstraints, normalizeAllergens, dietAllows,
  estimateEta, haversineKm, CITY_CENTROIDS, type PolicyDish, type PolicyRestaurant, type Diet,
} from "../src/index.js";

const R: PolicyRestaurant = { id: "R001", city: "Bengaluru", isOpen: true };
const dish = (o: Partial<PolicyDish> = {}): PolicyDish => ({
  id: "D0001", restaurantId: "R001", vegType: "veg", jainFriendly: false, allergens: [], pricePaise: 10000, ...o,
});
const c = (diet: Diet, allergens: string[] = [], extra = {}) =>
  mergeConstraints({ diet, allergens, city: "Bengaluru" }, extra);
const codes = (d: PolicyDish, cons = c("nonveg"), r = R) => evaluateDish(cons, d, r).map((v) => v.code);

describe("diet matrix (4 diets × 3 veg types × jain flag)", () => {
  it("applies the unit ceiling independently of quantity and total", () => {
    const limit = c("veg", [], { maxPricePaise: 10000, maxTotalPaise: 30000 });
    expect(codes(dish({ pricePaise: 10000 }), limit)).toEqual([]);
    expect(codes(dish({ pricePaise: 10001 }), limit)).toEqual(["BUDGET_EXCEEDED"]);
  });
  const cases: [Diet, string, boolean, boolean][] = [
    ["veg", "veg", false, true], ["veg", "veg", true, true], ["veg", "egg", false, false], ["veg", "nonveg", false, false],
    ["jain", "veg", true, true], ["jain", "veg", false, false], ["jain", "egg", true, false], ["jain", "nonveg", false, false],
    ["eggetarian", "veg", false, true], ["eggetarian", "egg", false, true], ["eggetarian", "nonveg", false, false],
    ["nonveg", "veg", false, true], ["nonveg", "egg", false, true], ["nonveg", "nonveg", false, true],
  ];
  it.each(cases)("%s × %s (jain=%s) → %s", (diet, vt, jain, ok) => {
    expect(dietAllows(diet, vt, jain)).toBe(ok);
  });
  it("fails closed on unknown veg_type / null jain", () => {
    for (const d of DIETS) expect(dietAllows(d, "fish", true)).toBe(false);
    expect(dietAllows("jain", "veg", null)).toBe(false);
  });
});

describe("allergens", () => {
  it("normalizes aliases", () => {
    expect(normalizeAllergens(["Peanuts", "milk", "prawns", "Tree Nuts", "wheat"]).canonical)
      .toEqual(["dairy", "gluten", "peanut", "tree_nut", "shellfish"]);
  });
  it("expands ambiguous 'nuts' conservatively", () => {
    expect(normalizeAllergens(["nuts"]).canonical).toEqual(["peanut", "tree_nut"]);
  });
  it("reports unknown terms instead of dropping them", () => {
    expect(codes(dish(), c("veg", ["mustard"]))).toContain("METADATA_INVALID");
    expect(normalizeAllergens(["constructor"]).unknown).toEqual(["constructor"]);
    expect(normalizeAllergens(["mustard"]).unknown).toEqual(["mustard"]);
  });
  it("blocks a dish containing any prohibited allergen", () => {
    expect(codes(dish({ allergens: ["dairy", "soy"] }), c("veg", ["soy"]))).toContain("ALLERGEN_VIOLATION");
    expect(codes(dish({ allergens: ["dairy"] }), c("veg", ["soy"]))).not.toContain("ALLERGEN_VIOLATION");
  });
  it("treats missing metadata as unsafe, not safe", () => {
    expect(codes(dish({ allergens: null }))).toContain("METADATA_INVALID");
    expect(codes(dish({ allergens: ["mystery"] }), c("nonveg", ["peanut"]))).toContain("METADATA_INVALID");
  });
});

describe("request constraints can only tighten the profile", () => {
  it("cannot weaken diet", () => {
    expect(mergeConstraints({ diet: "jain", allergens: [], city: "Pune" }, { diet: "nonveg" }).diet).toBe("jain");
    expect(mergeConstraints({ diet: "nonveg", allergens: [], city: "Pune" }, { diet: "veg" }).diet).toBe("veg");
  });
  it("cannot drop profile allergens, only add", () => {
    const m = mergeConstraints({ diet: "veg", allergens: ["peanut"], city: "Pune" }, { extraAllergens: ["soy"] });
    expect(m.allergens).toEqual(["soy", "peanut"]);
  });
});

describe("restaurant/city/ownership rules", () => {
  it("rejects closed restaurants", () => expect(codes(dish(), c("nonveg"), { ...R, isOpen: false })).toContain("RESTAURANT_CLOSED"));
  it("rejects city mismatch", () => expect(codes(dish(), c("nonveg"), { ...R, city: "Mumbai" })).toContain("CITY_MISMATCH"));
  it("rejects dish from another restaurant", () => expect(codes(dish({ restaurantId: "R002" }))).toContain("DISH_RESTAURANT_MISMATCH"));
});

describe("cart: quantity, budget, ₹2,000 boundary", () => {
  const line = (price: number, qty: number, id = "D0001") => ({ dish: dish({ id, pricePaise: price }), restaurant: R, quantity: qty });
  it.each([0, -1, 1.5, 26, NaN])("rejects quantity %s", (q) => {
    expect(evaluateCart(c("veg"), [line(10000, q)]).violations.map((v) => v.code)).toContain("INVALID_QUANTITY");
  });
  it("empty cart is not ok", () => expect(evaluateCart(c("veg"), []).ok).toBe(false));
  it("explicit budget: exactly at cap passes, 1 paisa over fails", () => {
    const cons = c("veg", [], { maxTotalPaise: 30000 });
    expect(evaluateCart(cons, [line(30000, 1)]).ok).toBe(true);
    expect(evaluateCart(cons, [line(30001, 1)]).violations.map((v) => v.code)).toContain("BUDGET_EXCEEDED");
  });
  it("₹2,000 boundary: exactly ₹2,000 needs no ack; ₹2,000.01 does", () => {
    expect(evaluateCart(c("veg"), [line(200000, 1)]).requiredAcks).toEqual([]);
    expect(evaluateCart(c("veg"), [line(200001, 1)]).requiredAcks).toEqual(["high_value"]);
  });
  it("10 × ₹270 needs high-value ack (bulk scenario)", () => {
    expect(evaluateCart(c("veg"), [line(27000, 10)]).requiredAcks).toContain("high_value");
  });
  it("default budget exceeded needs ack, never silent", () => {
    const cons = mergeConstraints({ diet: "veg", allergens: [], city: "Bengaluru", defaultBudgetPaise: 40000 });
    expect(evaluateCart(cons, [line(40000, 1)]).requiredAcks).toEqual([]);
    const over = evaluateCart(cons, [line(40001, 1)]);
    expect(over.ok).toBe(true);
    expect(over.requiredAcks).toEqual(["default_budget"]);
  });
  it("rejects multi-restaurant carts", () => {
    const l2 = { dish: dish({ id: "D0002", restaurantId: "R002" }), restaurant: { ...R, id: "R002" }, quantity: 1 };
    expect(evaluateCart(c("veg"), [line(100, 1), l2]).violations.map((v) => v.code)).toContain("MULTI_RESTAURANT_CART");
  });
  it("total uses integer arithmetic", () => expect(evaluateCart(c("veg"), [line(34300, 3)]).totalPaise).toBe(102900));
});

describe("ETA", () => {
  it("haversine sanity (Bengaluru centroid ↔ itself = 0)", () => {
    expect(haversineKm(CITY_CENTROIDS.Bengaluru!, CITY_CENTROIDS.Bengaluru!)).toBe(0);
    expect(haversineKm({ lat: 12.9716, lng: 77.5946 }, { lat: 13.0827, lng: 80.2707 })).toBeGreaterThan(280);
  });
  it("prep + travel, flagged simulated", () => {
    const e = estimateEta([20], { lat: 12.97, lng: 77.59 }, { lat: 12.97, lng: 77.59 })!;
    expect(e.minutes).toBe(20);
    expect(e.simulated).toBe(true);
  });
  it("multi-item prep = max + 2/extra item", () => {
    expect(estimateEta([10, 25, 15], { lat: 1, lng: 1 }, { lat: 1, lng: 1 })!.prepMinutes).toBe(29);
  });
  it("never fabricates when inputs are missing", () => {
    expect(estimateEta([20], null, { lat: 1, lng: 1 })).toBeNull();
    expect(estimateEta([], { lat: 1, lng: 1 }, { lat: 1, lng: 1 })).toBeNull();
    expect(estimateEta([20], { lat: NaN, lng: 1 }, { lat: 1, lng: 1 })).toBeNull();
  });
});

describe("allergens written as people say them", () => {
  it.each([
    [["severe peanut"], ["peanut"]], [["peanut allergy"], ["peanut"]], [["allergic to milk"], ["dairy"]], [["lactose intolerant"], ["dairy"]],
    [["gluten-free"], ["gluten"]], [["treenuts"], ["tree_nut"]], [["peanuts and shellfish"], ["peanut", "shellfish"]], [["paneer, ghee"], ["dairy"]],
    [["none"], []], [["No allergies"], []],
  ])("%j", (input, expected) => expect(normalizeAllergens(input)).toEqual({ canonical: expected, unknown: [] }));
  it("keeps the whole term unknown when any part is not labelled", () => {
    for (const term of ["sesame", "fish", "peanut and sesame"]) expect(normalizeAllergens([term]).unknown).toEqual([term]);
  });
});

describe("fish or seafood allergy", () => {
  const profile = (allergens: string[]) => mergeConstraints({ diet: "nonveg", allergens, city: "Pune" });
  const restaurant = { id: "R1", city: "Pune", isOpen: true };
  const dish = (vegType: "veg" | "egg" | "nonveg") => ({ id: "D1", restaurantId: "R1", vegType, jainFriendly: false, allergens: [] as string[], pricePaise: 100 });
  it("serves only vegetarian and egg dishes, never an unlabelled non-veg one", () => {
    for (const term of ["fish", "severe fish allergy", "seafood", "no seafood", "machli"]) {
      const c = profile([term]);
      expect(evaluateDish(c, dish("veg"), restaurant), term).toEqual([]);
      expect(evaluateDish(c, dish("egg"), restaurant), term).toEqual([]);
      expect(evaluateDish(c, dish("nonveg"), restaurant).map((v) => v.code), term).toEqual(["ALLERGEN_VIOLATION"]);
    }
    expect(profile(["seafood"]).allergens).toEqual(["shellfish"]);
    expect(profile(["crustaceans", "mollusc", "squid"])).toMatchObject({ allergens: ["shellfish"], unknownAllergens: [] });
  });
  it("still blocks everything when the same phrase names something unlabelled", () => {
    expect(evaluateDish(profile(["fish and sesame"]), dish("veg"), restaurant).map((v) => v.code)).toEqual(["METADATA_INVALID"]);
  });
});

describe("everyday allergen phrases", () => {
  it("reads them as the allergen meant", () => {
    for (const [term, want] of [["cashew nuts", ["tree_nut"]], ["cashew nut allergy", ["tree_nut"]], ["peanut butter", ["peanut"]], ["peanut oil", ["peanut"]], ["soy milk", ["soy"]]] as const)
      expect(normalizeAllergens([term]), term).toEqual({ canonical: want, unknown: [] });
    expect(mergeConstraints({ diet: "nonveg", allergens: ["fish and peanut"], city: "Pune" })).toMatchObject({ allergens: ["peanut"], unknownAllergens: [], avoidFish: true });
  });
});
