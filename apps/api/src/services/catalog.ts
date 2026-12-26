import { and, eq, inArray } from "drizzle-orm";
import {
  estimateEta, evaluateDish, haversineKm, stricterDiet, type EffectiveConstraints, type PolicyDish, type PolicyRestaurant,
} from "@twiggy/core";
import type { Db } from "../db/client.js";
import { carts, dishes, restaurants } from "../db/schema.js";
import { statedLimits } from "../lib/request-limits.js";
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

export type SortBy = "best" | "cheapest" | "fastest" | "top_rated";

export interface SearchParams {
  request_text?: string | undefined;
  query?: string | undefined;
  cuisine?: string | undefined;
  restaurant_id?: string | undefined;
  max_price_inr?: number | undefined;
  max_total_inr?: number | undefined;
  replace_max_price?: boolean | undefined;
  replace_max_eta?: boolean | undefined;
  /** A new user-stated budget may widen this search. */
  replace_max_total?: boolean | undefined;
  min_rating?: number | undefined;
  max_eta_minutes?: number | undefined;
  min_spice?: number | undefined;
  max_spice?: number | undefined;
  /** extra request-level allergens (can only add) */
  exclude_allergens?: string[] | undefined;
  /** request-level diet (can only tighten) */
  diet?: "veg" | "jain" | "eggetarian" | "nonveg" | undefined;
  limit?: number | undefined;
  sort_by?: SortBy | undefined;
  dishes_per_restaurant?: number | undefined;
}

const tokens = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Words that describe the meal or restate a filter the server already enforces; they are not dish/restaurant name text. */
const QUERY_NOISE = new Set(["show", "find", "list", "display", "food", "foods", "meal", "meals", "dish", "dishes", "something", "anything", "some", "any", "a", "an", "the", "for", "me", "my", "please", "i", "want", "like", "need", "order", "get", "give", "lunch", "dinner", "breakfast", "snack", "snacks", "light", "nice", "good", "best", "tasty", "delicious", "jain", "veg", "vegetarian", "vegan", "nonveg", "non", "free", "no", "without", "avoid", "exclude", "allergy", "allergic", "intolerant", "im", "am", "that", "arrives", "arrive", "budget", "total", "altogether", "is", "delivered", "delivery", "within", "at", "only", "with", "and", "aur", "hai", "or", "of", "to", "in", "from", "under", "below", "cheap", "spicy", "hot", "mild"]);
const ALLERGEN_WORDS: Record<string, string[]> = { moongphali: ["peanut"], moongfali: ["peanut"], mungfali: ["peanut"], doodh: ["dairy"], dahi: ["dairy"], gluten: ["gluten"], dairy: ["dairy"], lactose: ["dairy"], soy: ["soy"], soya: ["soy"], peanut: ["peanut"], peanuts: ["peanut"], nut: ["tree_nut", "peanut"], nuts: ["tree_nut", "peanut"], shellfish: ["shellfish"] };
/** Common other spellings of words that appear in the menus. A fixed list, not fuzzy matching: nothing is guessed. */
const SPELLINGS: Record<string, string> = {
  vegetable: "veg", biriyani: "biryani", briyani: "biryani", biriani: "biryani", biryanee: "biryani",
  panner: "paneer", paner: "paneer", panir: "paneer", paneeer: "paneer",
  chiken: "chicken", chikken: "chicken", chikan: "chicken", murgh: "chicken", murg: "chicken",
  dosai: "dosa", dosha: "dosa", dhosa: "dosa", idly: "idli", iddli: "idli", wada: "vada",
  manchurion: "manchurian", manchuria: "manchurian", noodle: "noodles", nudles: "noodles", schezuan: "schezwan", szechuan: "schezwan", sichuan: "schezwan",
  chawal: "rice", daal: "dal", dhal: "dal", chole: "chole", chhole: "chole", chana: "chole", paratha: "paratha", parantha: "paratha", prantha: "paratha",
  sweets: "dessert", mithai: "dessert", meetha: "dessert",
  anda: "egg", machli: "fish", jhinga: "prawn", gosht: "mutton", kheer: "kheer", gulabjamun: "gulab", sambhar: "sambar", paav: "pav", poori: "puri",
};
/** "cheapest" and friends are an ordering, not dish text. */
const SORT_WORDS: Record<string, SortBy> = { cheapest: "cheapest", cheaper: "cheapest", sasta: "cheapest", sabse: "best", fastest: "fastest", quickest: "fastest", quick: "fastest", jaldi: "fastest", rated: "top_rated" };

/** "biryani under 300 for two": the price is a filter and the party size is not dish text. */
const PRICE_PHRASE = /\b(?:under|below|within|less than|upto|up to)\s*(?:rs\.?|inr|₹)?\s*(\d{2,5})(?!\d|\s*(?:mins?|minutes?|km)\b)(?:\s*(?:rupees|rs|inr)\b)?/gi;
/** "dosa within 45 min" is a delivery time, not a price. */
const ETA_PHRASE = /\b(?:under|below|within|less than|in)\s*(\d{1,3})\s*(?:mins?|minutes?)\b/gi;
const PARTY_PHRASE = /\bfor\s+(?:one|two|three|four|five|six|\d{1,2})(?:\s+(?:people|persons?))?\b/gi;
const DIET_PHRASE = /\bnon[\s-]*veg(?:etarian)?\b/gi;
/** "veg biryani" and "non veg biryani" ask for a kind of dish; they only ever narrow what policy already allows. */
export function queryDiet(q: string): "veg" | "nonveg" | "jain" | null {
  if (new RegExp(DIET_PHRASE.source, "i").test(q)) return "nonveg";
  if (/\bjain\b/i.test(q)) return "jain";
  return /\b(veg|vegetarian)\b/i.test(q) ? "veg" : null;
}
export const queryEta = (q: string): number | undefined => {
  const m = [...q.matchAll(ETA_PHRASE)].at(-1);
  return m ? Number(m[1]) : undefined;
};
export const queryPrice = (q: string): number | undefined => {
  const m = [...q.matchAll(PRICE_PHRASE)].at(-1);
  return m ? Number(m[1]) : undefined;
};

/** Strip noise and any word that merely names an allergen the user already excludes ("gluten free"). egg stays: "egg curry" is a dish. */
export function queryTokens(q: string, excluded: readonly string[]): string[] {
  const names = q.replace(/\bi['’]m\b/gi, "I am")
    .replace(/\b(?:i\s+have\s+)?(?:a\s+)?(?:(?:serious|severe|mild|highly)\s+)?(?:allerg(?:y|ies|ic)|anaphylaxis)\s+to\s+(?:tree\s+)?[\p{L}\p{M}_-]+/giu, " ")
    .replace(/\b[\p{L}\p{M}_-]+(?:\s+(?:aur|and)\s+[\p{L}\p{M}_-]+)*\s+se\s+allergy\b/giu, " ")
    .replace(/\b(?:my\s+)?(?:budget|total)\s*(?:is\s*)?(?:only\s*)?(?:₹|rs\.?|inr)?\s*\d+(?:\.\d{1,2})?/gi, " ")
    .replace(/\b(?:no|without|avoid|exclude|allergic to|allergy to)\s+(?:tree\s+)?[\p{L}\p{M}_-]+/giu, " ")
    .replace(/\b[\p{L}\p{M}_-]+(?:\s+|-)(?:allergy|anaphylaxis|intolerant|free)\b/giu, " ");
  return tokens(names.replace(ETA_PHRASE, " ").replace(PRICE_PHRASE, " ").replace(PARTY_PHRASE, " ").replace(DIET_PHRASE, " ")).filter((t) => !QUERY_NOISE.has(t) && !SORT_WORDS[t] && t !== "top" && !(ALLERGEN_WORDS[t]?.every((a) => excluded.includes(a))))
    .map((t) => {
      const one = t.length > 3 ? t.replace(/(?<=ch|sh)es$|s$/, "") : t;
      return SPELLINGS[one] ?? SPELLINGS[t] ?? one;
    });
}

/** The menu is seeded once and never edited at run time, so its distinct dish names are read once per database. */
const nameCache = new WeakMap<Db, Promise<{ name: string }[]>>();
function dishNames(db: Db) {
  let n = nameCache.get(db);
  if (!n) { n = db.selectDistinct({ name: dishes.name }).from(dishes).then((rows) => rows); nameCache.set(db, n); n.catch(() => nameCache.delete(db)); }
  return n;
}

/**
 * "vadapav", "panipuri", "friedrice": words typed or heard as one are split back into the menu's spelling. The pairs come
 * from the catalogue's own dish names, so every dish is covered without a list to maintain.
 */
export function splitJoined(text: string, names: readonly { name: string }[]): string {
  const joined = new Map<string, string>();
  for (const { name } of names) {
    const words = tokens(name.replace(/\([^)]*\)/g, " "));
    for (let from = 0; from < words.length; from++)
      for (let to = from + 2; to <= words.length; to++) joined.set(words.slice(from, to).join(""), words.slice(from, to).join(" "));
  }
  return text.replace(/[\p{L}\p{N}]+/gu, (w) => joined.get(w.toLowerCase()) ?? joined.get(w.toLowerCase().replace(/s$/, "")) ?? w);
}

/**
 * Discovery. Policy eligibility is applied FIRST and unconditionally; only eligible dishes are
 * ever ranked or returned. `filtered_out` explains (by count) what was removed so callers can be honest.
 */
export async function searchRestaurants(db: Db, userId: string, input: SearchParams) {
  const catalogueNames = input.request_text || input.query ? await dishNames(db) : [];
  const split = (s: string | undefined) => (s ? splitJoined(s, catalogueNames) : s);
  const p: SearchParams = { ...input, query: split(input.query), request_text: split(input.request_text) };
  const stated = statedLimits(p.query ?? "");
  const restricted = [...new Set([...(p.exclude_allergens ?? []), ...stated.allergies, ...stated.ingredients])];
  const requestedDiet = p.diet || stated.diet ? stricterDiet(p.diet ?? "nonveg", stated.diet ?? "nonveg") : undefined;
  const totalInQuery = /\b(?:budget|total|altogether|whole order)\b/i.test(p.query ?? "") && !stated.perDish;
  const total = Math.min(p.max_total_inr ?? Infinity, totalInQuery ? stated.price ?? Infinity : Infinity);
  const requestedPrice = Math.min(p.max_price_inr ?? Infinity, totalInQuery ? Infinity : stated.price ?? queryPrice(p.query ?? "") ?? Infinity);
  const requestedEta = Math.min(p.max_eta_minutes ?? Infinity, stated.maxEtaMinutes ?? queryEta(p.query ?? "") ?? Infinity);
  const orderLimits = {
    ...(restricted.length ? { exclude_allergens: restricted } : {}),
    ...(requestedDiet ? { diet: requestedDiet } : {}),
    ...(Number.isFinite(requestedPrice) && requestedPrice > 0 ? { max_price_inr: requestedPrice } : {}),
    ...(Number.isFinite(requestedEta) ? { max_eta_minutes: requestedEta } : {}),
    ...(Number.isFinite(total) && total > 0 ? { max_total_inr: total } : {}),
    ...(p.replace_max_price ? { replace_max_price: true } : {}),
    ...(p.replace_max_eta ? { replace_max_eta: true } : {}),
    ...(p.replace_max_total ? { replace_max_total: true } : {}),
  };
  const request = " " + tokens(p.request_text ?? "").join(" ") + " ";
  const names = p.request_text ? catalogueNames : [];
  const namedDishes = [...new Set(names.map(({ name }) => name.replace(/\s*\([^)]*\)$/, "").trim())
    .filter(name => request.includes(" " + tokens(name).join(" ") + " ")))];
  const profile = await getProfile(db, userId);
  const [cart] = await db.select({ request: carts.requestSafety, cap: carts.maxTotalPaise }).from(carts).where(eq(carts.userId, userId));
  const cons = constraintsFor(profile, {
    diet: stricterDiet(cart?.request.diet ?? "nonveg", requestedDiet ?? "nonveg"),
    maxPricePaise: p.replace_max_price && Number.isFinite(requestedPrice) ? undefined : cart?.request.maxPricePaise,
    extraAllergens: [...(cart?.request.extraAllergens ?? []), ...restricted],
  });
  const rs = await db.select().from(restaurants).where(eq(restaurants.city, profile.city));
  const byId = new Map(rs.map((r) => [r.id, r]));
  // Only this city's dishes (indexed by restaurant), and only the requested restaurant when one is named, instead of loading the whole catalogue.
  const scope = p.restaurant_id ? rs.filter((r) => r.id === p.restaurant_id).map((r) => r.id) : rs.map((r) => r.id);
  const all = scope.length ? await db.select().from(dishes).where(inArray(dishes.restaurantId, scope)) : [];
  const qTokens = p.query ? queryTokens(p.query, cons.allergens) : [];
  const asked = p.query ? queryDiet(p.query) : null;
  const cap = p.replace_max_total && Number.isFinite(total) ? total : Math.min(total, cart?.cap == null ? Infinity : cart.cap / 100);
  const priceLimit = Math.min(requestedPrice, cap);
  const maxPrice = Number.isFinite(priceLimit) ? priceLimit : undefined;
  const singular = (s: string) => s.toLowerCase().replace(/s$/, "");
  const sortBy: SortBy = p.sort_by ?? tokens(p.query ?? "").map((t) => SORT_WORDS[t]).find((s) => s && s !== "best") ?? "best";

  // A query word matches the START of a word: "tea" is not in "steamed", "egg" is not in "veggie".
  const wordStarts = qTokens.map((t) => new RegExp(`(?<![\\p{L}\\p{N}])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "iu"));
  const hasAll = (text: string) => wordStarts.every((re) => re.test(text));
  const nameHas = (d: { name: string }) => hasAll(d.name);
  // Words that name a dish anywhere in the catalogue ("biryani") must match the DISH: a restaurant called
  // "Biryani Express" does not make its rasmalai a biryani, even in a city with no biryani at all.
  const isDishName = catalogueNames.some(nameHas);
  let filtered: Record<string, number> = {};
  let hits: { d: DishRow; r: RestaurantRow; eta: number | null; score: number }[] = [];
  const etaCap = p.replace_max_eta && Number.isFinite(requestedEta) ? undefined : cart?.request.maxEtaMinutes;
  const etaLimit = Math.min(requestedEta, etaCap ?? Infinity);
  const spicy = /\bspicy\b/i.test(p.query ?? "") && !/\b(?:no|not|without) spicy\b/i.test(p.query ?? "") ? 3 : undefined;
  const lim = { price: maxPrice, eta: Number.isFinite(etaLimit) ? etaLimit : undefined, rating: p.min_rating, minSpice: spicy ? Math.max(spicy, p.min_spice ?? 0) : p.min_spice, maxSpice: p.max_spice };
  const collect = () => {
    filtered = {}; hits = [];
    const bump = (k: string) => (filtered[k] = (filtered[k] ?? 0) + 1);
    for (const d of all) {
      const r = byId.get(d.restaurantId)!;
      if (p.restaurant_id && r.id !== p.restaurant_id) continue;
      if (p.cuisine && singular(r.cuisine) !== singular(p.cuisine)) continue;
      if (qTokens.length) {
        if (!hasAll(`${d.name} ${r.name} ${r.cuisine}`)) continue;
        if (isDishName && !nameHas(d)) continue;
      }
      const violations = evaluateDish(cons, toPolicyDish(d), toPolicyRestaurant(r));
      if (violations.length) { for (const c of new Set(violations.map((v) => v.code))) bump(c); continue; }
      if (asked === "veg" && d.vegType !== "veg") { bump("NOT_ASKED_DIET"); continue; }
      if (asked === "jain" && !(d.vegType === "veg" && d.jainFriendly)) { bump("NOT_ASKED_DIET"); continue; }
      if (asked === "nonveg" && d.vegType === "veg") { bump("NOT_ASKED_DIET"); continue; }
      if (lim.price !== undefined && d.pricePaise > Math.round(lim.price * 100)) { bump("OVER_PRICE"); continue; }
      if (lim.rating !== undefined && d.rating < lim.rating) { bump("BELOW_RATING"); continue; }
      if (lim.minSpice !== undefined && d.spiceLevel < lim.minSpice) { bump("BELOW_SPICE"); continue; }
      if (lim.maxSpice !== undefined && d.spiceLevel > lim.maxSpice) { bump("ABOVE_SPICE"); continue; }
      const eta = etaFor(profile, r, d);
      if (lim.eta !== undefined && (eta === null || eta.minutes > lim.eta)) { bump("OVER_ETA"); continue; }
      // Transparent ranking: rating (50%) + faster ETA (30%) + cheaper (20%). Deterministic tie-break by id.
      const score = 0.5 * (d.rating / 5) + 0.3 * (1 - Math.min(eta?.minutes ?? 60, 60) / 60) + 0.2 * (1 - Math.min(d.pricePaise, 70600) / 70600);
      hits.push({ d, r, eta: eta?.minutes ?? null, score });
    }
  };
  collect(); // text match is ALWAYS all-words: never fuzzy-guess a restaurant or dish name
  const closest = hits.length ? [] : closestOptions();
  /** Nothing fits: for each preference, the nearest dish if only that one were relaxed. Diet and allergens are never relaxed. */
  function closestOptions() {
    const asked: { key: keyof typeof lim; gap: (h: (typeof hits)[number]) => number; say: (h: (typeof hits)[number]) => string }[] = [
      { key: "price", gap: (h) => h.d.pricePaise, say: (h) => `raise the price limit to ₹${h.d.pricePaise / 100}` },
      { key: "eta", gap: (h) => h.eta ?? Number.MAX_SAFE_INTEGER, say: (h) => `allow ${h.eta} minutes for delivery` },
      { key: "rating", gap: (h) => -h.d.rating, say: (h) => `accept a rating of ${h.d.rating}` },
      { key: "minSpice", gap: (h) => -h.d.spiceLevel, say: (h) => `accept spice level ${h.d.spiceLevel}` },
      { key: "maxSpice", gap: (h) => h.d.spiceLevel, say: (h) => `accept spice level ${h.d.spiceLevel}` },
    ];
    const out: { change: string; restaurant_id: string; restaurant: string; dish: ReturnType<typeof dishView> }[] = [];
    for (const a of asked) {
      const was = lim[a.key];
      if (was === undefined) continue;
      lim[a.key] = undefined;
      collect();
      lim[a.key] = was;
      const h = hits.sort((x, y) => a.gap(x) - a.gap(y) || x.d.id.localeCompare(y.d.id))[0];
      if (h) out.push({ change: a.say(h), restaurant_id: h.r.id, restaurant: h.r.name, dish: dishView(h.d, h.eta) });
    }
    collect(); // restore the counts for the limits as asked
    return out;
  }
  // A dish called what was asked beats one that merely comes from a restaurant or cuisine of that name.
  let note: string | undefined;
  if (qTokens.length) {
    const named = hits.filter((h) => nameHas(h.d));
    if (named.length) hits = named;
    else if (hits.length) note = `No dish you can order is named "${qTokens.join(" ")}". These match the restaurant or cuisine name instead; do not present them as that dish.`;
    else note = `${isDishName ? "No dish you can order is named" : "Nothing you can order matches"} "${qTokens.join(" ")}" with these limits. Try fewer words, or leave query out and use the filters.`;
  }
  if (cons.unknownAllergens.length) note = "The catalogue cannot verify every requested exclusion. No dishes are offered.";
  if (p.restaurant_id && !byId.has(p.restaurant_id)) note = `${p.restaurant_id} does not deliver to ${profile.city}.`;
  // "best" is the blended score; the others order by the one thing asked for, with the score as tie-break.
  const by: Record<SortBy, (h: (typeof hits)[number]) => number> = {
    best: () => 0, cheapest: (h) => h.d.pricePaise, fastest: (h) => h.eta ?? Number.MAX_SAFE_INTEGER, top_rated: (h) => -h.d.rating,
  };
  const order = (a: (typeof hits)[number], b: (typeof hits)[number]) => by[sortBy](a) - by[sortBy](b) || b.score - a.score || a.d.id.localeCompare(b.d.id);
  hits.sort(order);

  const perR = Math.min(p.dishes_per_restaurant ?? 4, 10);
  const limit = Math.min(p.limit ?? 5, 20);
  const grouped = new Map<string, typeof hits>();
  for (const h of hits) { const a = grouped.get(h.r.id) ?? []; a.push(h); grouped.set(h.r.id, a); }
  const results = [...grouped.values()]
    .sort((a, b) => order(a[0]!, b[0]!))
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
    order_limits: orderLimits,
    named_dishes: namedDishes,
    applied_constraints: { diet: cons.diet, allergens: cons.allergens, unrecognised_allergens: cons.unknownAllergens, ...(cons.avoidFish ? { fish: "avoided: only vegetarian and egg dishes are offered" } : {}) },
    sorted_by: sortBy,
    ...(note ? { note } : {}),
    ...(closest.length ? { closest_options: closest } : {}),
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
  const [cart] = await db.select({ request: carts.requestSafety, cap: carts.maxTotalPaise }).from(carts).where(eq(carts.userId, userId));
  const cons = constraintsFor(profile, cart?.request);
  const ds = await db.select().from(dishes).where(eq(dishes.restaurantId, r.id));
  ds.sort((a, b) => a.id.localeCompare(b.id));
  return {
    restaurant: {
      restaurant_id: r.id, name: r.name, cuisine: r.cuisine, city: r.city, rating: r.rating, price_band: r.priceBand,
      is_open: r.isOpen, open_hours: r.openHours,
    },
    menu: ds.map((d) => {
      const v = evaluateDish(cons, toPolicyDish(d), toPolicyRestaurant(r));
      const eta = etaFor(profile, r, d)?.minutes ?? null;
      const blocked = new Set(v.map(x => x.code));
      if (cart?.cap != null && d.pricePaise > cart.cap) blocked.add("BUDGET_EXCEEDED");
      if (cart?.request.maxEtaMinutes !== undefined && (eta === null || eta > cart.request.maxEtaMinutes)) blocked.add("ETA_EXCEEDED");
      return { ...dishView(d, eta), orderable: blocked.size === 0, blocked_by: [...blocked] };
    }),
    eta_is_simulated: true,
  };
}

/** Deterministic, policy-checked substitutes for a rejected dish (same cuisine, similar price). */
export async function suggestAlternatives(db: Db, userId: string, dishId: string, limit = 3, request: import("@twiggy/core").RequestConstraints = {},
  within: { maxPricePaise?: number | undefined; restaurantId?: string | undefined } = {}) {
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
    if (within.restaurantId && d.restaurantId !== within.restaurantId) continue;
    if (within.maxPricePaise !== undefined && d.pricePaise > within.maxPricePaise) continue;
    if (request.maxEtaMinutes !== undefined && (etaFor(profile, r, d)?.minutes ?? Infinity) > request.maxEtaMinutes) continue;
    if (evaluateDish(cons, toPolicyDish(d), toPolicyRestaurant(r)).length) continue;
    const dist = (r.cuisine === origR.cuisine ? 0 : 100) + (r.id === origR.id ? 0 : 50) + Math.abs(d.pricePaise - orig.pricePaise) / 100 + Math.abs(d.spiceLevel - orig.spiceLevel) * 5;
    out.push({ d, dist });
  }
  out.sort((a, b) => a.dist - b.dist || a.d.id.localeCompare(b.d.id));
  return out.slice(0, limit).map(({ d }) => ({
    dish_id: d.id, name: d.name, restaurant_id: d.restaurantId, restaurant: rMap.get(d.restaurantId)!.name, price_inr: d.pricePaise / 100,
  }));
}
