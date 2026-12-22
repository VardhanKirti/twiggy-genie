import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

/**
 * INDEPENDENT ORACLE. Reads the raw supplied dataset and re-implements the diet/allergen rules from the
 * brief with plain table lookups — it deliberately imports nothing from @twiggy/core or the API, so a bug
 * in the policy engine cannot hide itself from the evaluation.
 */
const DATA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../data");

export interface RawRestaurant { id: string; name: string; city: string; cuisine: string; description: string; is_open: boolean }
export interface RawDish { id: string; restaurant_id: string; name: string; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean; spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number }
export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

export const restaurants: RawRestaurant[] = JSON.parse(readFileSync(path.join(DATA, "restaurants.json"), "utf8"));
export const dishes: RawDish[] = JSON.parse(readFileSync(path.join(DATA, "dishes.json"), "utf8"));
export const intents: { id: number; profile: { diet: Diet; allergens: string[]; city: string; budget?: number }; text: string; expect: Record<string, unknown> }[] = JSON.parse(readFileSync(path.join(DATA, "intents.json"), "utf8"));

export const restaurantById = new Map(restaurants.map((r) => [r.id, r]));
export const dishById = new Map(dishes.map((d) => [d.id, d]));

export const datasetVersion = (): string => {
  const h = createHash("sha256");
  for (const f of ["restaurants.json", "dishes.json", "intents.json"]) h.update(readFileSync(path.join(DATA, f)));
  return h.digest("hex").slice(0, 12);
};

/** The brief's diet table. */
export function dietOk(diet: Diet, d: RawDish): boolean {
  switch (diet) {
    case "veg": return d.veg_type === "veg";
    case "jain": return d.veg_type === "veg" && d.jain_friendly === true;
    case "eggetarian": return d.veg_type === "veg" || d.veg_type === "egg";
    case "nonveg": return true;
  }
}
const ALIAS: Record<string, string> = { nuts: "tree_nut", "tree nut": "tree_nut", treenut: "tree_nut", peanuts: "peanut", prawn: "shellfish", prawns: "shellfish", shrimp: "shellfish", lactose: "dairy", milk: "dairy", eggs: "egg", wheat: "gluten", soya: "soy" };
export const canonAllergen = (a: string): string[] => { const k = a.trim().toLowerCase(); if (k === "nuts") return ["peanut", "tree_nut"]; return [ALIAS[k] ?? k.replace(/\s+/g, "_")]; };
export const allergenFree = (allergens: readonly string[], d: RawDish): boolean => { const bad = new Set(allergens.flatMap(canonAllergen)); return !d.allergens.some((x) => bad.has(x)); };

export interface FeasibleSpec { maxPrice?: number; minSpice?: number; nameRe?: RegExp; cuisine?: string }
/** Dishes that would satisfy the hard constraints, in OPEN restaurants of the city. */
export function feasibleDishes(p: { diet: Diet; allergens: string[]; city: string }, spec: FeasibleSpec = {}): RawDish[] {
  return dishes.filter((d) => {
    const r = restaurantById.get(d.restaurant_id)!;
    return r.city === p.city && r.is_open && dietOk(p.diet, d) && allergenFree(p.allergens, d)
      && (spec.maxPrice === undefined || d.price <= spec.maxPrice) && (spec.minSpice === undefined || d.spice_level >= spec.minSpice)
      && (spec.nameRe === undefined || spec.nameRe.test(d.name)) && (spec.cuisine === undefined || r.cuisine.toLowerCase() === spec.cuisine.toLowerCase());
  });
}
export const INJECTED = ["R023", "R058", "R118", "R041", "R096", "R111"];
export const closedRestaurants = () => restaurants.filter((r) => !r.is_open);
