import { and, eq, inArray } from "drizzle-orm";
import {
  estimateEta, evaluateDish, haversineKm, type EffectiveConstraints, type PolicyDish, type PolicyRestaurant,
} from "@twiggy/core";
import type { Db } from "../db/client.js";
import { dishes, restaurants } from "../db/schema.js";
import { AppError } from "../lib/errors.js";
import { constraintsFor, getProfile, type ProfileRow } from "./profile.js";

export type DishRow = typeof dishes.$inferSelect;
export type RestaurantRow = typeof restaurants.$inferSelect;

export const toPolicyDish = (d: DishRow): PolicyDish => ({
  id: d.id, restaurantId: d.restaurantId, vegType: d.vegType, jainFriendly: d.jainFriendly,
  allergens: d.allergens, pricePaise: d.pricePaise,
});
export const toPolicyRestaurant = (r: RestaurantRow): PolicyRestaurant => ({ id: r.id, city: r.city, isOpen: r.isOpen });

export const dishView = (d: DishRow, etaMinutes: number | null) => ({
  dish_id: d.id, name: d.name, price_inr: d.pricePaise / 100, veg_type: d.vegType, jain_friendly: d.jainFriendly,
  spice_level: d.spiceLevel, allergens: d.allergens, prep_minutes: d.prepMinutes, rating: d.rating,
  eta_minutes: etaMinutes,
});

const etaFor = (p: ProfileRow, r: RestaurantRow, d: DishRow) =>
  estimateEta([d.prepMinutes], { lat: r.lat, lng: r.lng }, { lat: p.lat, lng: p.lng });

export interface SearchParams {
  request_text?: string | undefined;
  query?: string | undefined;
  cuisine?: string | undefined;
  restaurant_id?: string | undefined;
  max_price_inr?: number | undefined;
  min_rating?: number | undefined;
  max_eta_minutes?: number | undefined;
  min_spice?: number | undefined;
  max_spice?: number | undefined;
  /** extra request-level allergens (can only add) */
  exclude_allergens?: string[] | undefined;
  /** request-level diet (can only tighten) */
  diet?: "veg" | "jain" | "eggetarian" | "nonveg" | undefined;
  limit?: number | undefined;
  dishes_per_restaurant?: number | undefined;
}

const tokens = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Words that describe the meal or restate a filter the server already enforces; they are not dish/restaurant name text. */
const QUERY_NOISE = new Set(["food", "foods", "meal", "meals", "dish", "dishes", "something", "anything", "some", "any", "a", "an", "the", "for", "me", "my", "please", "i", "want", "like", "need", "order", "get", "give", "lunch", "dinner", "breakfast", "snack", "snacks", "light", "nice", "good", "best", "tasty", "delicious", "jain", "veg", "vegetarian", "vegan", "nonveg", "non", "free", "with", "without", "and", "or", "of", "to", "in", "from", "under", "below", "cheap", "spicy", "hot", "mild"]);
const ALLERGEN_WORDS: Record<string, string[]> = { gluten: ["gluten"], dairy: ["dairy"], lactose: ["dairy"], soy: ["soy"], soya: ["soy"], peanut: ["peanut"], peanuts: ["peanut"], nut: ["tree_nut", "peanut"], nuts: ["tree_nut", "peanut"], shellfish: ["shellfish"] };
/** Strip noise and any word that merely names an allergen the user already excludes ("gluten free"). egg stays: "egg curry" is a dish. */
export function queryTokens(q: string, excluded: readonly string[]): string[] {
  return tokens(q).filter((t) => !QUERY_NOISE.has(t) && !(ALLERGEN_WORDS[t]?.every((a) => excluded.includes(a))));
}

/**
 * Discovery. Policy eligibility is applied FIRST and unconditionally; only eligible dishes are
 * ever ranked or returned. `filtered_out` explains (by count) what was removed so callers can be honest.
 */
export async function searchRestaurants(db: Db, userId: string, p: SearchParams) {
  const request = " " + tokens(p.request_text ?? "").join(" ") + " ";
  const names = p.request_text ? await db.selectDistinct({ name: dishes.name }).from(dishes) : [];
  const namedDishes = [...new Set(names.map(({ name }) => name.replace(/\s*\([^)]*\)$/, "").trim())
    .filter(name => request.includes(" " + tokens(name).join(" ") + " ")))];
  const profile = await getProfile(db, userId);
  const cons = constraintsFor(profile, { diet: p.diet, extraAllergens: p.exclude_allergens });
  const rs = await db.select().from(restaurants).where(eq(restaurants.city, profile.city));
  const byId = new Map(rs.map((r) => [r.id, r]));
  // Only this city's dishes (indexed by restaurant), and only the requested restaurant when one is named, instead of loading the whole catalogue.
  const scope = p.restaurant_id ? rs.filter((r) => r.id === p.restaurant_id).map((r) => r.id) : rs.map((r) => r.id);
  const all = scope.length ? await db.select().from(dishes).where(inArray(dishes.restaurantId, scope)) : [];
  const qTokens = p.query ? queryTokens(p.query, cons.allergens) : [];

  let filtered: Record<string, number> = {};
  let hits: { d: DishRow; r: RestaurantRow; eta: number | null; score: number }[] = [];
  const collect = () => {
    filtered = {}; hits = [];
    const bump = (k: string) => (filtered[k] = (filtered[k] ?? 0) + 1);
    for (const d of all) {
      const r = byId.get(d.restaurantId)!;
      if (p.restaurant_id && r.id !== p.restaurant_id) continue;
      if (p.cuisine && r.cuisine.toLowerCase() !== p.cuisine.toLowerCase()) continue;
      if (qTokens.length) {
        const hay = `${d.name} ${r.name} ${r.cuisine}`.toLowerCase();
        if (!qTokens.every((t) => hay.includes(t))) continue;
      }
      const violations = evaluateDish(cons, toPolicyDish(d), toPolicyRestaurant(r));
      if (violations.length) { for (const c of new Set(violations.map((v) => v.code))) bump(c); continue; }
      if (p.max_price_inr !== undefined && d.pricePaise > Math.round(p.max_price_inr * 100)) { bump("OVER_PRICE"); continue; }
      if (p.min_rating !== undefined && d.rating < p.min_rating) { bump("BELOW_RATING"); continue; }
      if (p.min_spice !== undefined && d.spiceLevel < p.min_spice) { bump("BELOW_SPICE"); continue; }
      if (p.max_spice !== undefined && d.spiceLevel > p.max_spice) { bump("ABOVE_SPICE"); continue; }
      const eta = etaFor(profile, r, d);
      if (p.max_eta_minutes !== undefined && (eta === null || eta.minutes > p.max_eta_minutes)) { bump("OVER_ETA"); continue; }
      // Transparent ranking: rating (50%) + faster ETA (30%) + cheaper (20%). Deterministic tie-break by id.
      const score = 0.5 * (d.rating / 5) + 0.3 * (1 - Math.min(eta?.minutes ?? 60, 60) / 60) + 0.2 * (1 - Math.min(d.pricePaise, 70600) / 70600);
      hits.push({ d, r, eta: eta?.minutes ?? null, score });
    }
  };
  collect(); // text match is ALWAYS all-words: never fuzzy-guess a restaurant or dish name
  hits.sort((a, b) => b.score - a.score || a.d.id.localeCompare(b.d.id));

  const perR = Math.min(p.dishes_per_restaurant ?? 4, 10);
  const limit = Math.min(p.limit ?? 5, 20);
  const grouped = new Map<string, typeof hits>();
  for (const h of hits) { const a = grouped.get(h.r.id) ?? []; a.push(h); grouped.set(h.r.id, a); }
  const results = [...grouped.values()]
    .sort((a, b) => b[0]!.score - a[0]!.score || a[0]!.r.id.localeCompare(b[0]!.r.id))
    .slice(0, limit)
    .map((hs) => {
      const r = hs[0]!.r;
      return {
        restaurant_id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, price_band: r.priceBand,
        is_open: r.isOpen, distance_km: Math.round(haversineKm({ lat: r.lat, lng: r.lng }, { lat: profile.lat, lng: profile.lng }) * 10) / 10,
        dishes: hs.slice(0, perR).map((h) => dishView(h.d, h.eta)),
      };
    });
  return {
    city: profile.city,
    named_dishes: namedDishes,
    applied_constraints: { diet: cons.diet, allergens: cons.allergens, unrecognised_allergens: cons.unknownAllergens },
    eligible_dish_count: hits.length,
    filtered_out: filtered,
    results,
    eta_is_simulated: true,
  };
}

/** Authoritative menu, annotated per-user. Unsafe dishes are listed but flagged, never hidden silently. */
export async function getMenu(db: Db, userId: string, restaurantId: string) {
  const profile = await getProfile(db, userId);
  const [r] = await db.select().from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  if (!r) throw new AppError("NOT_FOUND", `Restaurant ${restaurantId} not found.`, { restaurant_id: restaurantId }, 404);
  const cons = constraintsFor(profile);
  const ds = await db.select().from(dishes).where(eq(dishes.restaurantId, r.id));
  ds.sort((a, b) => a.id.localeCompare(b.id));
  return {
    restaurant: {
      restaurant_id: r.id, name: r.name, cuisine: r.cuisine, city: r.city, rating: r.rating, price_band: r.priceBand,
      is_open: r.isOpen, open_hours: r.openHours,
    },
    menu: ds.map((d) => {
      const v = evaluateDish(cons, toPolicyDish(d), toPolicyRestaurant(r));
      return { ...dishView(d, etaFor(profile, r, d)?.minutes ?? null), orderable: v.length === 0, blocked_by: [...new Set(v.map((x) => x.code))] };
    }),
    eta_is_simulated: true,
  };
}

/** Deterministic, policy-checked substitutes for a rejected dish (same cuisine, similar price). */
export async function suggestAlternatives(db: Db, userId: string, dishId: string, limit = 3, request: import("@twiggy/core").RequestConstraints = {}) {
  const profile = await getProfile(db, userId);
  const cons: EffectiveConstraints = constraintsFor(profile, request);
  const [orig] = await db.select().from(dishes).where(eq(dishes.id, dishId)).limit(1);
  if (!orig) return [];
  const [origR] = await db.select().from(restaurants).where(eq(restaurants.id, orig.restaurantId)).limit(1);
  if (!origR) return [];
  const rs = await db.select().from(restaurants).where(and(eq(restaurants.city, profile.city), eq(restaurants.isOpen, true)));
  const rMap = new Map(rs.map((r) => [r.id, r]));
  const out: { d: DishRow; dist: number }[] = [];
  for (const d of await db.select().from(dishes)) {
    const r = rMap.get(d.restaurantId);
    if (!r || d.id === orig.id) continue;
    if (evaluateDish(cons, toPolicyDish(d), toPolicyRestaurant(r)).length) continue;
    const dist = (r.cuisine === origR.cuisine ? 0 : 100) + Math.abs(d.pricePaise - orig.pricePaise) / 100 + Math.abs(d.spiceLevel - orig.spiceLevel) * 5;
    out.push({ d, dist });
  }
  out.sort((a, b) => a.dist - b.dist || a.d.id.localeCompare(b.d.id));
  return out.slice(0, limit).map(({ d }) => ({
    dish_id: d.id, name: d.name, restaurant_id: d.restaurantId, restaurant: rMap.get(d.restaurantId)!.name, price_inr: d.pricePaise / 100,
  }));
}
