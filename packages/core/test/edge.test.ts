import { describe, expect, it } from "vitest";
import {
  HIGH_VALUE_THRESHOLD_PAISE, estimateEta, evaluateDish, formatINR, isEligible, mergeConstraints, normalizeAllergens, paiseToRupees, rupeesToPaise,
  type PolicyDish, type PolicyRestaurant,
} from "../src/index.js";

const R: PolicyRestaurant = { id: "R001", city: "Bengaluru", isOpen: true };
const D: PolicyDish = { id: "D0001", restaurantId: "R001", vegType: "veg", jainFriendly: false, allergens: [], pricePaise: 10000 };
const here = { lat: 12.97, lng: 77.59 };

describe("money: integer paise at the core, rupees only at the edges", () => {
  it("converts exactly and rounds half-paise safely", () => {
    expect(rupeesToPaise(272)).toBe(27200);
    expect(rupeesToPaise(0.1 + 0.2)).toBe(30); // float noise never leaks into totals
    expect(paiseToRupees(27250)).toBe(272.5);
  });
  it("rejects negative, NaN and infinite amounts instead of producing a price", () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => rupeesToPaise(bad)).toThrow(RangeError);
  });
  it("formats Indian grouping, hiding .00 but keeping real paise", () => {
    expect(formatINR(200_000)).toBe("₹2,000");
    expect(formatINR(1_234_500)).toBe("₹12,345");
    expect(formatINR(27250)).toBe("₹272.50");
  });
  it("the high-value threshold is exactly ₹2,000", () => { expect(HIGH_VALUE_THRESHOLD_PAISE).toBe(rupeesToPaise(2000)); });
});

describe("ETA: never fabricated when data is missing or invalid", () => {
  it("returns null for missing coordinates, no items, NaN coordinates or non-positive prep", () => {
    expect(estimateEta([10], undefined as never, here)).toBeNull();
    expect(estimateEta([10], here, null as never)).toBeNull();
    expect(estimateEta([], here, here)).toBeNull();
    expect(estimateEta([10], { lat: Number.NaN, lng: 1 }, here)).toBeNull();
    expect(estimateEta([0], here, here)).toBeNull();
    expect(estimateEta([10, -5], here, here)).toBeNull();
    expect(estimateEta([Number.NaN], here, here)).toBeNull();
  });
});

describe("allergens: blank and unknown input", () => {
  it("ignores blanks, reports unknown names verbatim for the caller to refuse or flag", () => {
    const r = normalizeAllergens(["  ", "", "Peanuts", "kryptonite"]);
    expect(r.canonical).toContain("peanut");
    expect(r.unknown).toEqual(["kryptonite"]);
  });
  it("recognises severe allergy descriptions and still blocks unknown foods", () => {
    for (const term of ["peanut anaphylaxis", "highly allergic to peanuts", "anaphylactic peanut allergy"])
      expect(normalizeAllergens([term])).toEqual({ canonical: ["peanut"], unknown: [] });
    expect(normalizeAllergens(["highly allergic to sesame"]).unknown).toHaveLength(1);
  });
  it("normalizes case, spacing and separators", () => {
    expect(normalizeAllergens(["TREE  nut"]).canonical).toEqual(normalizeAllergens(["tree_nut"]).canonical);
  });
});

describe("policy helpers", () => {
  it("isEligible is exactly 'no violations'", () => {
    const cons = mergeConstraints({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" }, {});
    expect(isEligible(cons, D, R)).toBe(true);
    expect(isEligible(cons, { ...D, allergens: ["peanut"] }, R)).toBe(false);
    expect(isEligible(cons, { ...D, vegType: "nonveg" }, R)).toBe(false);
    expect(isEligible(cons, D, { ...R, isOpen: false })).toBe(false);
  });
  it("a diet violation names the diet so the UI can explain it", () => {
    const cons = mergeConstraints({ diet: "jain", allergens: [], city: "Bengaluru" }, {});
    const v = evaluateDish(cons, { ...D, jainFriendly: false }, R);
    expect(v.map((x) => x.code)).toContain("DIET_VIOLATION");
    expect(v.find((x) => x.code === "DIET_VIOLATION")!.message).toMatch(/jain/);
  });
});

describe("allergens: Hinglish and Hindi names", () => {
  it("maps spoken Indian names to the dataset allergens", () => {
    expect(normalizeAllergens(["moongphali", "kaju", "doodh", "anda", "gehu", "मूंगफली"])).toEqual({ canonical: ["dairy", "gluten", "peanut", "tree_nut", "egg"], unknown: [] });
  });
});
