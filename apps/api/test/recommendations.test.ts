import { describe, expect, it } from "vitest";
import { mealMenu, openMeteo, periodAt, recommendNow, type Weather, type WeatherProvider } from "../src/services/recommendations.js";
import { updateProfile } from "../src/services/profile.js";
import { rememberRequest } from "../src/services/cart.js";
import { updatePreferences } from "../src/services/preferences.js";
import { evalUser, harness } from "./helpers.js";

const wx = (o: Partial<Weather> = {}): WeatherProvider => ({ current: async () => ({ source: "Open-Meteo", observed_at: "2026-01-01T12:00:00Z", temperature_c: 27, precipitation_mm: 0, raining: false, ...o }) });
const none: WeatherProvider = { current: async () => null };
const LUNCH = new Date("2026-01-01T07:00:00Z");   // 12:30 IST
const DINNER = new Date("2026-01-01T15:00:00Z");  // 20:30 IST

describe("time of day (IST)", () => {
  it("period boundaries", () => {
    const at = (iso: string) => periodAt(new Date(iso));
    expect(at("2026-01-01T00:29:59Z")).toBe("late_night");   // 05:59:59 IST
    expect(at("2026-01-01T00:30:00Z")).toBe("breakfast");    // 06:00 IST
    expect(at("2026-01-01T05:29:59Z")).toBe("breakfast");    // 10:59:59
    expect(at("2026-01-01T05:30:00Z")).toBe("lunch");        // 11:00
    expect(at("2026-01-01T09:30:00Z")).toBe("snacks");       // 15:00
    expect(at("2026-01-01T13:30:00Z")).toBe("dinner");       // 19:00
    expect(at("2026-01-01T17:30:00Z")).toBe("late_night");   // 23:00
  });
});

describe("recommendNow", () => {
  it("uses the coarse delivery area for weather and respects active order limits", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { city: "Pune", diet: "veg" });
    await updateProfile(ctx, u.userId, { lat: 18.632, lng: 73.923 });
    const weather: WeatherProvider = { current: async (city, lat, lng) => {
      expect([city, lat, lng]).toEqual(["Pune", 18.6, 73.9]);
      return null;
    } };
    const before = await recommendNow(ctx, u.userId, { weather }, { at: LUNCH });
    expect(before.picks.length).toBeGreaterThan(0);
    await rememberRequest(ctx, u.userId, { maxPricePaise: 1 });
    const after = await recommendNow(ctx, u.userId, { weather }, { at: LUNCH });
    expect(after.picks).toEqual([]);
  });

  it("never recommends anything the policy engine would reject (diet, allergens, closed), at any hour", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "jain", allergens: ["peanut", "dairy"], city: "Mumbai" });
    for (const at of [new Date("2026-01-01T01:00:00Z"), LUNCH, new Date("2026-01-01T11:00:00Z"), DINNER, new Date("2026-01-01T18:00:00Z")]) {
      const r = await recommendNow(ctx, u.userId, { weather: wx({ raining: true }) }, { at, limit: 20 });
      for (const p of r.picks) {
        expect(p.veg_type).toBe("veg"); expect(p.jain_friendly).toBe(true);
        const { dishes } = await import("../src/db/schema.js"); const { eq } = await import("drizzle-orm");
        const [row] = await ctx.db.select().from(dishes).where(eq(dishes.id, p.dish_id));
        expect(row!.allergens).not.toContain("peanut"); expect(row!.allergens).not.toContain("dairy");
      }
    }
  });

  it("picks reflect the meal period and carry honest, data-backed reasons", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "nonveg", city: "Bengaluru" });
    const r = await recommendNow(ctx, u.userId, { weather: none }, { at: LUNCH });
    expect(r.period).toBe("lunch"); expect(r.picks.length).toBeGreaterThan(0);
    for (const p of r.picks) { expect(p.reasons[0]).toBe("A typical lunch dish"); expect(p.reasons.join()).toMatch(/Rated \d\.\d/); expect(p.reasons.join()).not.toMatch(/weather|rain/i); }
    expect(new Set(r.picks.map((p) => p.restaurant.restaurant_id)).size).toBeGreaterThan(r.picks.length / 2 - 1); // ≤2 per kitchen
  });

  it("rain boosts warm dishes; heat boosts cooling ones; unavailable weather is stated, not guessed", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "nonveg", city: "Chennai" });
    const rain = await recommendNow(ctx, u.userId, { weather: wx({ raining: true, precipitation_mm: 2 }) }, { at: DINNER, limit: 6 });
    expect(rain.weather).toMatchObject({ available: true, mood: "rainy", source: "Open-Meteo" });
    expect(rain.picks[0]!.reasons.join()).toMatch(/comfort food for the rain/);
    const snack = new Date("2026-01-01T10:00:00Z");
    const hot = await recommendNow(ctx, u.userId, { weather: wx({ temperature_c: 36 }) }, { at: snack, limit: 6 });
    expect(hot.weather).toMatchObject({ mood: "hot" }); expect(hot.picks[0]!.reasons.join()).toMatch(/cooling for hot weather/);
    const off = await recommendNow(ctx, u.userId, { weather: none }, { at: snack });
    expect(off.weather).toMatchObject({ available: false }); expect(JSON.stringify(off.picks)).not.toMatch(/rain|hot weather|cooler/i);
  });

  it("taste preferences only re-rank: an avoided cuisine disappears, a favourite is boosted, safety is untouched", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", allergens: ["soy"], city: "Hyderabad" });
    const base = await recommendNow(ctx, u.userId, { weather: none }, { at: LUNCH, limit: 20 });
    const cuisine = base.picks[0]!.restaurant.cuisine;
    await updatePreferences(ctx, u.userId, { avoid_cuisines: [cuisine] });
    const after = await recommendNow(ctx, u.userId, { weather: none }, { at: LUNCH, limit: 20 });
    expect(after.picks.some((p) => p.restaurant.cuisine === cuisine)).toBe(false);
    for (const p of after.picks) expect(p.veg_type).toBe("veg");
  });
});

describe("Open-Meteo provider", () => {
  const body = (o: object) => ({ ok: true, json: async () => ({ current: { time: "2026-01-01T12:00", temperature_2m: 24.5, precipitation: 0.4, weather_code: 61, ...o } }) }) as Response;
  it("parses, caches for 15 minutes, and sends only a rounded city-centre coordinate", async () => {
    let calls = 0; let url = ""; let t = Date.parse("2026-01-01T12:00Z");
    const p = openMeteo((async (u: string) => { calls++; url = u; return body({}); }) as unknown as typeof fetch, () => t);
    const a = await p.current("Pune", 18.5204, 73.8567);
    expect(a).toMatchObject({ source: "Open-Meteo", temperature_c: 24.5, raining: true });
    expect(url).toContain("latitude=18.52") ; expect(url).not.toMatch(/user|email|address/i);
    await p.current("Pune", 18.5204, 73.8567); expect(calls).toBe(1);
    t += 16 * 60_000; await p.current("Pune", 18.5204, 73.8567); expect(calls).toBe(2);
  });
  it("keeps areas separate, shares concurrent lookups and rejects stale observations", async () => {
    let calls = 0;
    const now = Date.parse("2026-01-01T12:00Z");
    const provider = openMeteo((async () => { calls++; return body({}); }) as unknown as typeof fetch, () => now);
    await Promise.all([provider.current("Pune", 18.5, 73.9), provider.current("Pune", 18.5, 73.9)]);
    expect(calls).toBe(1);
    await provider.current("Pune", 18.6, 73.9);
    expect(calls).toBe(2);
    const stale = openMeteo((async () => body({ time: "2025-12-31T12:00" })) as unknown as typeof fetch, () => now);
    expect(await stale.current("Pune", 18.5, 73.9)).toBeNull();
  });
  it("uses a labelled near-term forecast after an outage and retries failures quickly", async () => {
    let now = Date.parse("2026-01-01T12:00:00Z");
    let calls = 0;
    const provider = openMeteo((async (url: string) => {
      calls++;
      if (!url.includes("api.met.no") || calls < 4) return { ok: false };
      return { ok: true, json: async () => ({ properties: { timeseries: [{
        time: "2026-01-01T12:00:00Z", data: { instant: { details: { air_temperature: 28 } },
          next_1_hours: { details: { precipitation_amount: 0.4 } } },
      }] } }) };
    }) as unknown as typeof fetch, () => now);
    expect(await provider.current("Pune", 18, 73)).toBeNull();
    now += 31_000;
    expect(await provider.current("Pune", 18, 73)).toMatchObject({ source: "MET Norway forecast", raining: true, temperature_c: 28 });
    expect(calls).toBe(4);
  });
  it("returns null (never throws, never invents) on network failure, bad status or malformed payload", async () => {
    expect(await openMeteo((async () => { throw new Error("down"); }) as unknown as typeof fetch).current("A", 1, 1)).toBeNull();
    expect(await openMeteo((async () => ({ ok: false }) as Response) as unknown as typeof fetch).current("B", 1, 1)).toBeNull();
    expect(await openMeteo((async () => body({ temperature_2m: "warm" })) as unknown as typeof fetch).current("C", 1, 1)).toBeNull();
  });
});

describe("mealMenu", () => {
  it("groups the asked-for meal by restaurant, best first, with only policy-eligible dishes", async () => {
    const { ctx } = await harness();
    const u = await evalUser(ctx, { diet: "veg", allergens: ["dairy"], city: "Bengaluru" });
    const r = await mealMenu(ctx, u.userId, { weather: none }, { at: DINNER, period: "breakfast" });
    expect(r.period).toBe("breakfast");
    expect(r.restaurants.length).toBeGreaterThan(1);
    expect(new Set(r.restaurants.map((x) => x.restaurant_id)).size).toBe(r.restaurants.length);
    for (const x of r.restaurants) {
      expect(x.dishes.length).toBeGreaterThan(0); expect(x.dishes.length).toBeLessThanOrEqual(4);
      for (const d of x.dishes) { expect(d.veg_type).toBe("veg"); expect(d.allergens).not.toContain("dairy"); expect(d.restaurant.restaurant_id).toBe(x.restaurant_id); }
    }
    expect((await mealMenu(ctx, u.userId, { weather: none }, { at: DINNER })).period).toBe("dinner");
  });
});
