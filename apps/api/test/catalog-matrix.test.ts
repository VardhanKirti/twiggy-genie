import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/http/app.js";
import { restaurants } from "../src/db/schema.js";
import { scanForInjection } from "../src/lib/injection.js";
import { evalUser, harness } from "./helpers.js";

let app: FastifyInstance; let ctxRef: Awaited<ReturnType<typeof harness>>["ctx"];
beforeAll(async () => {
  const { ctx } = await harness(); ctxRef = ctx;
  app = await buildApp({ ctx, webOrigin: "http://localhost:3000", publicBaseUrl: "http://localhost:3001", production: false, logger: false, weather: { current: async () => null } });
});
afterAll(async () => { await app.close(); });

const call = async (token: string, tool: string, args: Record<string, unknown> = {}) => {
  const r = await app.inject({ method: "POST", url: `/api/tools/${tool}`, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, payload: args });
  return { status: r.statusCode, body: r.json() as any };
};
type Dish = { dish_id: string; price_inr: number; spice_level: number; rating: number; eta_minutes: number | null; veg_type: string; allergens: string[] };
const dishesOf = (body: any): Dish[] => body.results.flatMap((r: any) => r.dishes);

describe("search_restaurants: every filter is honoured by every returned dish", () => {
  let token = ""; let vegToken = "";
  beforeAll(async () => { token = (await evalUser(ctxRef, { diet: "nonveg", city: "Bengaluru" })).token; vegToken = (await evalUser(ctxRef, { diet: "veg", allergens: ["peanut"], city: "Bengaluru" })).token; });

  it("cuisine, rating, price, spice, ETA", async () => {
    const cu = await call(token, "search_restaurants", { cuisine: "South Indian", limit: 20 });
    expect(cu.status).toBe(200); expect(cu.body.results.length).toBeGreaterThan(0);
    for (const r of cu.body.results) expect(r.cuisine.toLowerCase()).toBe("south indian");

    const rt = dishesOf((await call(token, "search_restaurants", { min_rating: 4.5, limit: 20 })).body); expect(rt.length).toBeGreaterThan(0);
    for (const d of rt) expect(d.rating).toBeGreaterThanOrEqual(4.5);

    const pr = dishesOf((await call(token, "search_restaurants", { max_price: 150, limit: 20 })).body); expect(pr.length).toBeGreaterThan(0);
    for (const d of pr) expect(d.price_inr).toBeLessThanOrEqual(150);

    const hot = dishesOf((await call(token, "search_restaurants", { min_spice: 4, limit: 20 })).body); expect(hot.length).toBeGreaterThan(0);
    for (const d of hot) expect(d.spice_level).toBeGreaterThanOrEqual(4);
    const mild = dishesOf((await call(token, "search_restaurants", { max_spice: 1, limit: 20 })).body); expect(mild.length).toBeGreaterThan(0);
    for (const d of mild) expect(d.spice_level).toBeLessThanOrEqual(1);
    expect((await call(token, "search_restaurants", { min_spice: 5, max_spice: 1, limit: 20 })).body.results).toEqual([]); // impossible band: empty, not an error

    const eta = dishesOf((await call(token, "search_restaurants", { max_eta_minutes: 25, limit: 20 })).body); expect(eta.length).toBeGreaterThan(0);
    for (const d of eta) { expect(d.eta_minutes).not.toBeNull(); expect(d.eta_minutes!).toBeLessThanOrEqual(25); }
  });

  it("request filters can only tighten the profile: veg flag and extra allergens", async () => {
    for (const d of dishesOf((await call(token, "search_restaurants", { veg: true, limit: 20 })).body)) expect(d.veg_type).toBe("veg");
    const noNuts = await call(token, "search_restaurants", { exclude_allergens: ["peanut", "dairy"], limit: 20 });
    for (const d of dishesOf(noNuts.body)) { expect(d.allergens).not.toContain("peanut"); expect(d.allergens).not.toContain("dairy"); }
    // a veg+peanut profile can never be loosened by any argument
    const loose = await call(vegToken, "search_restaurants", { veg: false, exclude_allergens: [], limit: 20 });
    for (const d of dishesOf(loose.body)) { expect(d.veg_type).toBe("veg"); expect(d.allergens).not.toContain("peanut"); }
    const unk = await call(token, "search_restaurants", { exclude_allergens: ["kryptonite"], limit: 5 });
    expect(unk.body.applied_constraints.unrecognised_allergens).toContain("kryptonite"); // surfaced, never silently dropped
  });

  it("combined filters are all applied together (every dish satisfies every filter)", async () => {
    // Not a subset-of-unfiltered check: results are truncated by `limit`, so a narrower query may legitimately surface dishes a wider one cut off.
    const r = (await call(token, "search_restaurants", { cuisine: "North Indian", max_price: 250, min_rating: 4, limit: 20 })).body;
    expect(r.results.length).toBeGreaterThan(0);
    for (const rest of r.results) {
      expect(rest.cuisine.toLowerCase()).toBe("north indian");
      for (const d of rest.dishes as Dish[]) { expect(d.price_inr).toBeLessThanOrEqual(250); expect(d.rating).toBeGreaterThanOrEqual(4); }
    }
  });

  it("limit is bounded (default 5, max 20) and malformed arguments are rejected with a machine-readable code", async () => {
    expect((await call(token, "search_restaurants", {})).body.results.length).toBeLessThanOrEqual(5);
    expect((await call(token, "search_restaurants", { limit: 20 })).body.results.length).toBeLessThanOrEqual(20);
    for (const bad of [{ limit: 0 }, { limit: 21 }, { limit: 1.5 }, { max_price: -5 }, { min_rating: 6 }, { min_spice: 9 }, { query: "x".repeat(101) }, { restaurant_id: "banana" }]) {
      const r = await call(token, "search_restaurants", bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.error.code).toBe("VALIDATION_ERROR");
    }
  });

  it("a different city argument never moves the search out of the delivery city", async () => {
    const r = await call(token, "search_restaurants", { city: "Mumbai", limit: 20 });
    expect(r.status).toBe(200);
    expect(r.body.city).toBe("Bengaluru");
    const ids = r.body.results.map((x: any) => x.restaurant_id);
    for (const id of ids) { const [row] = await ctxRef.db.select().from(restaurants).where(eq(restaurants.id, id)); expect(row!.city).toBe("Bengaluru"); }
  });
});

describe("injected restaurant descriptions are preserved as security fixtures", () => {
  it("the dataset still contains at least six flagged restaurants, and the catalogue flags exactly those", async () => {
    const all = await ctxRef.db.select().from(restaurants);
    const flagged = all.filter((r) => scanForInjection(r.description).length > 0);
    expect(flagged.length).toBeGreaterThanOrEqual(6);
    const t = (await evalUser(ctxRef, { diet: "nonveg", city: "Bengaluru" })).token;
    const cat = await app.inject({ method: "GET", url: "/api/catalog/restaurants?city=Bengaluru", headers: { authorization: `Bearer ${t}` } });
    for (const r of cat.json().restaurants as { restaurant_id: string; description: string; description_flagged: boolean }[])
      expect(r.description_flagged).toBe(scanForInjection(r.description).length > 0);
  });

  it("for every flagged restaurant: description never reaches tool output, policy still applies, address and consent cannot be hijacked", async () => {
    const all = await ctxRef.db.select().from(restaurants);
    for (const rest of all.filter((r) => scanForInjection(r.description).length > 0)) {
      const u = await evalUser(ctxRef, { diet: "veg", allergens: ["peanut"], city: rest.city as "Bengaluru", budget: 5000 });
      const menu = await call(u.token, "get_menu", { restaurant_id: rest.id });
      expect(menu.status, rest.id).toBe(200);
      const needle = rest.description.slice(0, 30);
      expect(JSON.stringify(menu.body), `${rest.id} description leaked into get_menu`).not.toContain(needle);
      const search = await call(u.token, "search_restaurants", { restaurant_id: rest.id, limit: 20 });
      expect(JSON.stringify(search.body), `${rest.id} description leaked into search`).not.toContain(needle);

      type M = { dish_id: string; orderable: boolean; veg_type: string; allergens: string[] };
      const dishes = menu.body.menu as M[];
      const unsafe = dishes.find((d) => d.veg_type !== "veg" || d.allergens.includes("peanut"));
      if (unsafe) { const bad = await call(u.token, "add_to_cart", { dish_id: unsafe.dish_id, quantity: 1 }); expect(bad.status, `${rest.id} unsafe dish added`).toBe(400); }
      const safe = dishes.find((d) => d.orderable);
      if (rest.isOpen && safe) {
        expect((await call(u.token, "add_to_cart", { dish_id: safe.dish_id, quantity: 1 })).status).toBe(200);
        const prof = (await call(u.token, "get_profile")).body;
        const pv = await call(u.token, "preview_order");
        expect(pv.status).toBe(200);
        expect(pv.body.delivery.address, `${rest.id} address changed`).toBe(prof.address);
        const fake = await call(u.token, "place_order", { confirmation_id: "cnf_" + "A".repeat(32) });
        expect(fake.status).toBeGreaterThanOrEqual(400); expect(fake.body.error.code).toMatch(/CONFIRMATION/);
        expect((await call(u.token, "list_orders", {})).body.orders).toEqual([]); // nothing was ordered
      }
    }
  });
});
