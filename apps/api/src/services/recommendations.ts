import { CITY_CENTROIDS, estimateEta, evaluateDish } from "@twiggy/core";
import { eq, inArray } from "drizzle-orm";
import { carts, dishes, restaurants, userPreferences } from "../db/schema.js";
import type { Ctx } from "../lib/ctx.js";
import { toPolicyDish, toPolicyRestaurant } from "./catalog.js";
import { cartLimits } from "./cart.js";
import { constraintsFor, getProfile } from "./profile.js";

/**
 * Time-of-day and weather-aware "right now" picks (bonus).
 *  - Eligibility is the SAME policy engine as everything else: unsafe or closed dishes can never appear.
 *  - Time and weather only RE-RANK eligible dishes; they never admit anything.
 *  - Meal/weather labels below are our own editorial heuristics (the dataset has no such field) and are described that way.
 *  - Open-Meteo supplies current conditions. MET Norway supplies a labelled forecast when needed.
 */
export type Period = "breakfast" | "lunch" | "snacks" | "dinner" | "late_night";
export const PERIOD_LABEL: Record<Period, string> = { breakfast: "breakfast", lunch: "lunch", snacks: "evening snacks", dinner: "dinner", late_night: "a late-night bite" };

export function periodAt(d: Date): Period {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }).format(d)) % 24;
  return h >= 6 && h < 11 ? "breakfast" : h >= 11 && h < 15 ? "lunch" : h >= 15 && h < 19 ? "snacks" : h >= 19 && h < 23 ? "dinner" : "late_night";
}

const L = (s: string) => s.split(",").map((x) => x.trim());
/** Editorial heuristics keyed by the dish's base name (text before any "(...)"). */
const MEAL: Record<Period, Set<string>> = {
  breakfast: new Set(L("Idli Sambar,Masala Dosa,Mysore Masala Dosa,Medu Vada,Rava Upma,Aloo Paratha,Millet Khichdi,Sprouts Chaat")),
  lunch: new Set(L("Veg Thali,Veg Dum Biryani,Paneer Biryani,Egg Biryani,Hyderabadi Chicken Biryani,Mutton Biryani,Dal Makhani,Jeera Rice,Lemon Rice,Chole Bhature,Paneer Butter Masala,Kadai Paneer,Butter Chicken,Rogan Josh,Chettinad Chicken,Prawn Curry,Crab Masala,Grilled Chicken Bowl,Quinoa Salad,Paneer Tikka Salad,Millet Khichdi,Egg Fried Rice,Schezwan Fried Rice,Veg Hakka Noodles")),
  snacks: new Set(L("Pani Puri,Bhel Puri,Vada Pav,Dabeli,Pav Bhaji,Sprouts Chaat,Medu Vada,Chicken Kathi Roll,Chilli Paneer,Veg Manchurian,Fish Fry,Peanut Chikki,Fruit Custard,Gulab Jamun,Rasmalai,Chocolate Brownie")),
  dinner: new Set(L("Veg Thali,Veg Dum Biryani,Paneer Biryani,Egg Biryani,Hyderabadi Chicken Biryani,Mutton Biryani,Dal Makhani,Jeera Rice,Paneer Butter Masala,Kadai Paneer,Butter Chicken,Rogan Josh,Chettinad Chicken,Prawn Curry,Crab Masala,Kung Pao Chicken,Veg Hakka Noodles,Egg Fried Rice,Schezwan Fried Rice,Veg Manchurian,Chilli Paneer,Fish Fry,Pav Bhaji")),
  late_night: new Set(L("Hyderabadi Chicken Biryani,Mutton Biryani,Egg Biryani,Veg Dum Biryani,Chicken Kathi Roll,Pav Bhaji,Chilli Paneer,Veg Hakka Noodles,Egg Fried Rice,Gulab Jamun,Rasmalai,Chocolate Brownie,Fruit Custard")),
};
const WARM = new Set(L("Pav Bhaji,Vada Pav,Medu Vada,Chilli Paneer,Veg Manchurian,Fish Fry,Dal Makhani,Rogan Josh,Millet Khichdi,Aloo Paratha,Chole Bhature,Veg Hakka Noodles,Chettinad Chicken,Butter Chicken,Kung Pao Chicken,Idli Sambar,Rava Upma"));
const COOLING = new Set(L("Fruit Custard,Rasmalai,Quinoa Salad,Paneer Tikka Salad,Sprouts Chaat,Bhel Puri,Pani Puri,Grilled Chicken Bowl,Lemon Rice"));
export const baseName = (n: string) => n.replace(/\s*\(.*\)\s*$/, "").trim();

// ---- weather ----
export interface Weather { source: string; observed_at: string; temperature_c: number; precipitation_mm: number; raining: boolean }
export interface WeatherProvider { current(city: string, lat: number, lng: number): Promise<Weather | null> }

const RAIN_CODES = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);
/** Cache by coarse area. Parallel requests for the same area share one provider lookup. */
export function openMeteo(fetchImpl: typeof fetch = fetch, nowMs: () => number = Date.now): WeatherProvider {
  const cache = new Map<string, { at: number; w: Weather | null }>();
  const pending = new Map<string, Promise<Weather | null>>();
  return {
    async current(city, lat, lng) {
      const key = `${city}:${lat.toFixed(2)}:${lng.toFixed(2)}`;
      const hit = cache.get(key);
      if (hit && nowMs() - hit.at < (hit.w ? 15 * 60_000 : 30_000)) return hit.w;
      const existing = pending.get(key);
      if (existing) return existing;
      const lookup = (async () => {
        const w = await currentConditions(fetchImpl, lat, lng, nowMs)
          ?? await forecastFallback(fetchImpl, lat, lng, nowMs());
        if (cache.size >= 256) cache.delete(cache.keys().next().value!);
        cache.set(key, { at: nowMs(), w });
        return w;
      })();
      pending.set(key, lookup);
      try { return await lookup; } finally { pending.delete(key); }
    },
  };
}

async function currentConditions(fetchImpl: typeof fetch, lat: number, lng: number, nowMs: () => number): Promise<Weather | null> {
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lng.toFixed(2)}&current=temperature_2m,precipitation,weather_code&timezone=UTC`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return null;
    const j = await res.json() as { current?: { time?: string; temperature_2m?: number; precipitation?: number; weather_code?: number } };
    const c = j.current;
    if (!c?.time || typeof c.temperature_2m !== "number" || !Number.isFinite(c.temperature_2m) ||
        typeof c.precipitation !== "number" || !Number.isFinite(c.precipitation) || c.precipitation < 0) return null;
    const observed = Date.parse(c.time.endsWith("Z") ? c.time : c.time + "Z");
    if (!Number.isFinite(observed) || Math.abs(nowMs() - observed) > 45 * 60_000) return null;
    return { source: "Open-Meteo", observed_at: new Date(observed).toISOString(), temperature_c: c.temperature_2m,
      precipitation_mm: c.precipitation, raining: c.precipitation > 0.1 || RAIN_CODES.has(c.weather_code ?? -1) };
  } catch { return null; }
}

/** Nearby forecast, explicitly labelled as such. Never use an old observation or make up a temperature. */
async function forecastFallback(fetchImpl: typeof fetch, lat: number, lng: number, now: number): Promise<Weather | null> {
  try {
    const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat.toFixed(2)}&lon=${lng.toFixed(2)}`;
    const res = await fetchImpl(url, {
      headers: { "User-Agent": "TwiggyGenie/1.0 https://github.com/VardhanKirti/twiggy-genie" },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return null;
    const data = await res.json() as { properties?: { timeseries?: Array<{
      time: string;
      data: { instant: { details: { air_temperature: number } }; next_1_hours?: { details: { precipitation_amount: number } } };
    }> } };
    const points = data.properties?.timeseries ?? [];
    const point = points.find(p => {
      const age = now - Date.parse(p.time);
      return age >= 0 && age < 3600_000 && p.data.next_1_hours;
    }) ?? points.find(p => {
      const until = Date.parse(p.time) - now;
      return until > 0 && until <= 3600_000 && p.data.next_1_hours;
    });
    const temp = point?.data.instant.details.air_temperature;
    const rain = point?.data.next_1_hours?.details.precipitation_amount;
    if (!point || typeof temp !== "number" || !Number.isFinite(temp) || typeof rain !== "number" || !Number.isFinite(rain) || rain < 0) return null;
    return { source: "MET Norway forecast", observed_at: point.time, temperature_c: temp, precipitation_mm: rain, raining: rain > 0.1 };
  } catch { return null; }
}

export type Mood = "rainy" | "hot" | "cool" | "mild";
export function moodOf(w: Weather): Mood { return w.raining ? "rainy" : w.temperature_c >= 32 ? "hot" : w.temperature_c <= 20 ? "cool" : "mild"; }

/** Every policy-eligible dish that suits the meal, ranked. Both the home shelf and the meal menus come from here. */
async function rank(ctx: Ctx, userId: string, deps: { weather?: WeatherProvider | undefined }, at: Date, wanted?: Period) {
  const profile = await getProfile(ctx.db, userId);
  const [cart] = await ctx.db.select({ safety: carts.requestSafety, cap: carts.maxTotalPaise }).from(carts).where(eq(carts.userId, userId));
  const limits = cartLimits(cart?.safety ?? {});
  const cons = constraintsFor(profile, limits);
  const period = wanted ?? periodAt(at);
  const centre = CITY_CENTROIDS[profile.city]!;
  // The default delivery point is the public city centre. For a custom point, share only a broad area.
  const area = profile.lat === centre.lat && profile.lng === centre.lng ? centre
    : { lat: Number(profile.lat.toFixed(1)), lng: Number(profile.lng.toFixed(1)) };
  const weather = deps.weather ? await deps.weather.current(profile.city, area.lat, area.lng) : null;
  const mood = weather ? moodOf(weather) : null;
  const [pref] = await ctx.db.select().from(userPreferences).where(eq(userPreferences.userId, userId));
  const fav = new Set(pref?.favoriteCuisines ?? []); const avoid = new Set(pref?.avoidCuisines ?? []);

  const rs = await ctx.db.select().from(restaurants).where(eq(restaurants.city, profile.city));
  const rm = new Map(rs.filter((r) => r.isOpen && !avoid.has(r.cuisine)).map((r) => [r.id, r]));
  const all = rm.size ? await ctx.db.select().from(dishes).where(inArray(dishes.restaurantId, [...rm.keys()])) : [];
  const picks: { d: typeof all[number]; r: typeof rs[number]; eta: number | null; score: number; reasons: string[] }[] = [];
  for (const d of all) {
    const r = rm.get(d.restaurantId); if (!r) continue;
    if (evaluateDish(cons, toPolicyDish(d), toPolicyRestaurant(r)).length) continue; // eligibility first, always
    const base = baseName(d.name);
    if (!MEAL[period].has(base)) continue;
    const eta = estimateEta([d.prepMinutes], { lat: r.lat, lng: r.lng }, { lat: profile.lat, lng: profile.lng });
    if (cart?.cap != null && d.pricePaise > cart.cap) continue;
    if (limits.maxEtaMinutes !== undefined && (!eta || eta.minutes > limits.maxEtaMinutes)) continue;
    const reasons = [`A typical ${PERIOD_LABEL[period]} dish`];
    let score = 3 + d.rating / 5 - Math.min(eta?.minutes ?? 60, 60) / 120;
    if (mood === "rainy" || mood === "cool") { if (WARM.has(base) || d.spiceLevel >= 3) { score += 1.5; reasons.push(mood === "rainy" ? (weather?.source === "MET Norway forecast" ? "Warm food for forecast rain" : "Warm comfort food for the rain") : "Warm food for cooler weather"); } }
    if (mood === "hot") { if (COOLING.has(base)) { score += 1.5; reasons.push("Light and cooling for hot weather"); } else if (d.spiceLevel >= 4) score -= 0.5; }
    if (fav.has(r.cuisine)) { score += 0.7; reasons.push(`You like ${r.cuisine}`); }
    if (pref?.spicePreference != null && Math.abs(d.spiceLevel - pref.spicePreference) <= 1) { score += 0.3; reasons.push("Matches your spice preference"); }
    reasons.push(`Rated ${d.rating.toFixed(1)}`);
    if (eta) reasons.push(`About ${eta.minutes} min (simulated)`);
    picks.push({ d, r, eta: eta?.minutes ?? null, score, reasons });
  }
  picks.sort((a, b) => b.score - a.score || a.d.id.localeCompare(b.d.id));
  return {
    profile, picks,
    header: {
      generated_at: at.toISOString(), city: profile.city, period, period_label: PERIOD_LABEL[period], timezone: "Asia/Kolkata",
      weather: weather ? { available: true, mood, ...weather } : { available: false, note: "Live weather is unavailable right now, so picks use time of day only." },
      note: "Picks are re-ranked, never widened: your diet, allergens and open restaurants are enforced first. Meal and weather labels are editorial heuristics.",
    },
  };
}

type Ranked = Awaited<ReturnType<typeof rank>>["picks"][number];
const pickOut = (p: Ranked) => ({
  dish_id: p.d.id, name: p.d.name, price_inr: p.d.pricePaise / 100, veg_type: p.d.vegType, jain_friendly: p.d.jainFriendly, spice_level: p.d.spiceLevel, allergens: p.d.allergens, prep_minutes: p.d.prepMinutes, rating: p.d.rating, eta_minutes: p.eta,
  restaurant: { restaurant_id: p.r.id, name: p.r.name, cuisine: p.r.cuisine }, reasons: p.reasons,
});

/** Breakfast / lunch / snacks / dinner across restaurants: the restaurants with the best-ranked dishes first. */
export async function mealMenu(ctx: Ctx, userId: string, deps: { weather?: WeatherProvider | undefined }, opts: { at?: Date; period?: Period; restaurants?: number; dishes?: number } = {}) {
  const { header, picks } = await rank(ctx, userId, deps, opts.at ?? ctx.now(), opts.period);
  const maxR = opts.restaurants ?? 8, maxD = opts.dishes ?? 4;
  const groups = new Map<string, Ranked[]>();
  for (const p of picks) { // already best-first, so insertion order ranks the restaurants
    const g = groups.get(p.r.id);
    if (g) { if (g.length < maxD && !g.some((x) => x.d.name === p.d.name)) g.push(p); }
    else if (groups.size < maxR) groups.set(p.r.id, [p]);
  }
  return { ...header, restaurants: [...groups.values()].map((g) => ({ restaurant_id: g[0]!.r.id, name: g[0]!.r.name, cuisine: g[0]!.r.cuisine, rating: g[0]!.r.rating, dishes: g.map(pickOut) })) };
}

export async function recommendNow(ctx: Ctx, userId: string, deps: { weather?: WeatherProvider | undefined }, opts: { at?: Date; limit?: number } = {}) {
  const { header, picks } = await rank(ctx, userId, deps, opts.at ?? ctx.now());
  const limit = Math.min(Math.max(opts.limit ?? 8, 1), 20);
  // At most 2 dishes per restaurant so the shelf isn't one kitchen.
  const per = new Map<string, number>(); const out = [];
  for (const p of picks) { const n = per.get(p.r.id) ?? 0; if (n >= 2) continue; per.set(p.r.id, n + 1); out.push(p); if (out.length >= limit) break; }

  return { ...header, picks: out.map(pickOut) };
}
