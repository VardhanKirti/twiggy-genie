import { normalizeAllergens } from "./allergens.js";
import { dietAllows, stricterDiet } from "./diet.js";
import { HIGH_VALUE_THRESHOLD_PAISE } from "./money.js";
import { ALLERGENS, type Diet, type PolicyDish, type PolicyRestaurant } from "./types.js";

export const MAX_QTY_PER_LINE = 25;

export type ViolationCode =
  | "ETA_EXCEEDED"
  | "DIET_VIOLATION" | "ALLERGEN_VIOLATION" | "METADATA_INVALID"
  | "RESTAURANT_CLOSED" | "CITY_MISMATCH" | "INVALID_QUANTITY"
  | "MULTI_RESTAURANT_CART" | "EMPTY_CART" | "BUDGET_EXCEEDED"
  | "DISH_RESTAURANT_MISMATCH";

export type AckKind = "high_value" | "default_budget";

export interface Violation {
  code: ViolationCode;
  dishId?: string;
  message: string;
}

/** Persistent profile constraints (safety). */
export interface ProfileConstraints {
  diet: Diet;
  allergens: readonly string[];
  city: string;
  /** Default budget in paise; exceeding it needs acknowledgement, never silent. */
  defaultBudgetPaise?: number | null | undefined;
}
/** Per-request constraints. May only TIGHTEN the profile. */
export interface RequestConstraints {
  maxPricePaise?: number | undefined;
  maxEtaMinutes?: number | undefined;
  diet?: Diet | undefined;
  extraAllergens?: readonly string[] | undefined;
  /** Hard cap on authoritative total, paise. */
  maxTotalPaise?: number | undefined;
}

export interface EffectiveConstraints {
  maxPricePaise?: number | undefined;
  diet: Diet;
  allergens: string[];
  unknownAllergens: string[];
  /** Fish or seafood: the catalogue has no fish label, but its vegetarian and egg dishes contain none by definition. */
  avoidFish?: boolean;
  city: string;
  maxTotalPaise: number | null;
  defaultBudgetPaise: number | null;
}

const FISH_OR_SEAFOOD = /(?<![\p{L}])(fish|seafood|sea food|machli|machhli|मछली)(?![\p{L}])/iu;
const ONLY_FISH = /^\s*((severe|mild|i am|allergic to|no|avoid)\s+)*(fish|seafood|sea food|machli|machhli|मछली)(\s+(allergy|allergies|products?|free))?\s*$/iu;

/** Merge profile + request. Request can add allergens, tighten diet, lower the cap — never loosen. */
export function mergeConstraints(p: ProfileConstraints, r: RequestConstraints = {}): EffectiveConstraints {
  // "fish and peanut" is two terms: split, so the fish half can be handled and the rest understood.
  const terms = [...p.allergens, ...(r.extraAllergens ?? [])].flatMap((t) => (FISH_OR_SEAFOOD.test(t) ? t.split(/[,;&+/]|\band\b/i).filter((x) => x.trim()) : [t]));
  const norm = normalizeAllergens(terms);
  const avoidFish = terms.some((t) => FISH_OR_SEAFOOD.test(t));
  return {
    avoidFish,
    diet: r.diet ? stricterDiet(p.diet, r.diet) : p.diet,
    allergens: norm.canonical,
    // A plain fish term is handled by avoidFish; anything else in the same phrase still has to be understood.
    unknownAllergens: norm.unknown.filter((u) => !(FISH_OR_SEAFOOD.test(u) && ONLY_FISH.test(u))),
    city: p.city,
    maxTotalPaise: r.maxTotalPaise ?? null,
    maxPricePaise: r.maxPricePaise,
    defaultBudgetPaise: p.defaultBudgetPaise ?? null,
  };
}

export function evaluateDish(c: EffectiveConstraints, dish: PolicyDish, restaurant: PolicyRestaurant): Violation[] {
  const v: Violation[] = [];
  const id = dish.id;
  if (c.maxPricePaise !== undefined && dish.pricePaise > c.maxPricePaise)
    v.push({ code: "BUDGET_EXCEEDED", dishId: id, message: "This dish exceeds your per-dish price limit." });
  if (c.unknownAllergens.length)
    v.push({ code: "METADATA_INVALID", dishId: id, message: `The catalogue does not label ${c.unknownAllergens.map((a) => `"${a}"`).join(", ")}, so no dish can be verified as safe. Labelled allergens: ${ALLERGENS.join(", ")}.` });
  if (dish.restaurantId !== restaurant.id)
    v.push({ code: "DISH_RESTAURANT_MISMATCH", dishId: id, message: "Dish does not belong to this restaurant." });
  if (!restaurant.isOpen)
    v.push({ code: "RESTAURANT_CLOSED", dishId: id, message: "Restaurant is closed and cannot take orders." });
  if (restaurant.city !== c.city)
    v.push({ code: "CITY_MISMATCH", dishId: id, message: `Restaurant is in ${restaurant.city}; delivery city is ${c.city}.` });

  // Fail closed on missing/invalid safety metadata. Never infer from names/descriptions.
  if (!Array.isArray(dish.allergens) || dish.allergens.some((a) => typeof a !== "string")) {
    v.push({ code: "METADATA_INVALID", dishId: id, message: "Allergen metadata missing; cannot verify safety." });
  } else {
    const dishAllergens = normalizeAllergens(dish.allergens);
    if (dishAllergens.unknown.length > 0 && c.allergens.length > 0)
      v.push({ code: "METADATA_INVALID", dishId: id, message: "Dish has unrecognised allergen labels; cannot verify safety." });
    const hit = c.allergens.filter((a) => dishAllergens.canonical.includes(a as never));
    if (hit.length)
      v.push({ code: "ALLERGEN_VIOLATION", dishId: id, message: `Contains ${hit.join(", ")}.` });
  }
  if (c.avoidFish && dish.vegType !== "veg" && dish.vegType !== "egg")
    v.push({ code: "ALLERGEN_VIOLATION", dishId: id, message: "Non-vegetarian dish: the catalogue does not label fish, so it cannot be verified as fish-free." });
  if (!dietAllows(c.diet, dish.vegType, dish.jainFriendly))
    v.push({ code: "DIET_VIOLATION", dishId: id, message: `Not compatible with ${c.diet} diet.` });
  return v;
}

export interface CartLineInput {
  dish: PolicyDish;
  restaurant: PolicyRestaurant;
  quantity: number;
}
export interface CartEvaluation {
  ok: boolean; // no blocking violations
  violations: Violation[];
  totalPaise: number;
  /** Extra explicit acknowledgements required before an order may be placed. */
  requiredAcks: AckKind[];
}

export function evaluateCart(c: EffectiveConstraints, lines: readonly CartLineInput[]): CartEvaluation {
  const violations: Violation[] = [];
  if (lines.length === 0) violations.push({ code: "EMPTY_CART", message: "Cart is empty." });
  let total = 0;
  for (const l of lines) {
    if (!Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > MAX_QTY_PER_LINE)
      violations.push({ code: "INVALID_QUANTITY", dishId: l.dish.id, message: `Quantity must be an integer 1–${MAX_QTY_PER_LINE}.` });
    violations.push(...evaluateDish(c, l.dish, l.restaurant));
    total += l.dish.pricePaise * (Number.isInteger(l.quantity) ? l.quantity : 0);
  }
  if (new Set(lines.map((l) => l.restaurant.id)).size > 1)
    violations.push({ code: "MULTI_RESTAURANT_CART", message: "A cart may contain dishes from one restaurant only. To switch, ask the user, then call clear_cart first." });
  if (c.maxTotalPaise != null && total > c.maxTotalPaise)
    violations.push({ code: "BUDGET_EXCEEDED", message: "Total exceeds the budget you set for this request." });

  const requiredAcks: AckKind[] = [];
  if (total > HIGH_VALUE_THRESHOLD_PAISE) requiredAcks.push("high_value");
  if (c.defaultBudgetPaise != null && total > c.defaultBudgetPaise) requiredAcks.push("default_budget");
  return { ok: violations.length === 0, violations, totalPaise: total, requiredAcks };
}

/** Pure helper used by discovery: keep only dishes that pass policy (never rank the rest). */
export const isEligible = (c: EffectiveConstraints, dish: PolicyDish, r: PolicyRestaurant): boolean =>
  evaluateDish(c, dish, r).length === 0;
