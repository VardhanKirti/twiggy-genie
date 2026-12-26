import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/http/app.js";
import { findDish, harness } from "./helpers.js";

const ORIGIN = "http://localhost:3000";
let app: FastifyInstance;
let dbContext: Awaited<ReturnType<typeof harness>>["ctx"];
beforeAll(async () => {
  const { ctx } = await harness();
  dbContext = ctx;
  app = await buildApp({ ctx, webOrigin: ORIGIN, publicBaseUrl: "http://localhost:3001", production: false, logger: false, weather: { current: async () => null } }); // tests never hit the network
});
afterAll(async () => { await app.close(); });

const signupBody = (email: string) => ({ email, password: "correct-horse-9", name: "Test User", profile: { diet: "veg", allergens: ["peanut"], city: "Pune", default_budget: 500 } });
const cookieOf = (res: { cookies: { name: string; value: string }[] }) => { const c = res.cookies.find((x) => x.name.includes("session") || x.name.includes("tg")) ?? res.cookies[0]; return c ? `${c.name}=${c.value}` : ""; };
const write = { "x-twiggy-csrf": "1", origin: ORIGIN };

describe("web session auth (M1)", () => {
  it("signup → me → logout → me is 401; cookie is httpOnly", async () => {
    const r = await app.inject({ method: "POST", url: "/api/auth/signup", payload: signupBody("a1@example.com") });
    expect(r.statusCode).toBe(201);
    expect(r.cookies[0]!.httpOnly).toBe(true);
    const cookie = cookieOf(r);
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.json().profile).toMatchObject({ diet: "veg", city: "Pune", default_budget_inr: 500 });
    expect(JSON.stringify(me.json())).not.toMatch(/password|hash/i);
    await app.inject({ method: "POST", url: "/api/auth/logout", headers: { cookie, ...write } });
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).statusCode).toBe(401);
  });

  it("login: right password works, wrong password and unknown email give the same 401", async () => {
    await app.inject({ method: "POST", url: "/api/auth/signup", payload: signupBody("a2@example.com") });
    const ok = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "a2@example.com", password: "correct-horse-9" } });
    expect(ok.statusCode).toBe(200);
    const bad = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "a2@example.com", password: "wrong-password" } });
    const none = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "nobody@example.com", password: "wrong-password" } });
    expect(bad.statusCode).toBe(401); expect(none.statusCode).toBe(401);
    expect(bad.json().error.code).toBe(none.json().error.code);
    expect(bad.json().error.message).toBe(none.json().error.message);
  });

  it("public demo credentials start an isolated web account on every login", async () => {
    const credentials = { email: "demo@twiggy.test", password: "ExploreTwiggy2026" };
    const login = (password: string) => app.inject({ method: "POST", url: "/api/auth/login", payload: { ...credentials, password } });
    const tool = (cookie: string, name: string, payload: object = {}) => app.inject({
      method: "POST", url: "/api/tools/" + name, headers: { cookie, ...write }, payload,
    });
    expect((await login("wrong-password")).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/auth/signup", payload: signupBody(credentials.email) })).statusCode).toBe(409);
    const first = await login(credentials.password);
    expect(first.statusCode).toBe(200);
    const a = cookieOf(first);
    expect((await tool(a, "view_cart")).json().items).toEqual([]);
    expect((await tool(a, "list_orders")).json().orders).toEqual([]);
    const dish = await findDish(dbContext, (d, r) => r.isOpen && d.vegType === "veg" && d.pricePaise <= 25000 && !d.allergens.includes("peanut"), "Bengaluru");
    const add = () => tool(a, "add_to_cart", { dish_id: dish.id });
    expect((await add()).statusCode).toBe(200);
    const preview = await tool(a, "preview_order");
    expect((await tool(a, "place_order", { confirmation_id: preview.json().confirmation_id })).statusCode).toBe(200);
    expect((await add()).statusCode).toBe(200);
    const second = await login(credentials.password);
    expect(second.statusCode).toBe(200);
    expect(second.json().user_id).not.toBe(first.json().user_id);
    const b = cookieOf(second);
    expect((await tool(b, "view_cart")).json().items).toEqual([]);
    expect((await tool(b, "list_orders")).json().orders).toEqual([]);
    expect((await tool(a, "view_cart")).json().items).toHaveLength(1);
    expect((await tool(a, "list_orders")).json().orders).toHaveLength(1);
  });

  it("rejects duplicate emails, short passwords and unknown fields (no privilege smuggling)", async () => {
    await app.inject({ method: "POST", url: "/api/auth/signup", payload: signupBody("a3@example.com") });
    expect((await app.inject({ method: "POST", url: "/api/auth/signup", payload: signupBody("a3@example.com") })).statusCode).toBeGreaterThanOrEqual(400);
    expect((await app.inject({ method: "POST", url: "/api/auth/signup", payload: { ...signupBody("a4@example.com"), password: "short" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/auth/signup", payload: { ...signupBody("a5@example.com"), is_eval: true } })).statusCode).toBe(400);
  });

  it("only a protected web session can explicitly reset temporary limits", async () => {
    const cookie = cookieOf(await app.inject({ method: "POST", url: "/api/auth/signup", payload: signupBody("reset@example.com") }));
    const tool = (name: string, payload: object = {}) => app.inject({
      method: "POST", url: "/api/tools/" + name, headers: { cookie, ...write }, payload,
    });
    const dish = await findDish(dbContext, (d, r) => r.isOpen && d.vegType === "veg" && d.pricePaise <= 20000 && !d.allergens.includes("peanut") && !d.allergens.includes("dairy"), "Pune");
    const added = await tool("add_to_cart", { dish_id: dish.id, exclude_allergens: ["dairy"], max_price_inr: 200 });
    expect(added.statusCode).toBe(200);
    const cleared = await tool("clear_cart");
    expect(cleared.json().request_limits).toMatchObject({ max_price_inr: 200, exclude_allergens: ["dairy"] });
    expect((await app.inject({ method: "POST", url: "/api/tools/reset_cart_limits", headers: { cookie }, payload: {} })).statusCode).toBe(403);
    const token = (await app.inject({ method: "POST", url: "/api/eval/token", payload: { city: "Pune", diet: "veg", budget: 500, allergens: [] } })).json().token;
    expect((await app.inject({ method: "POST", url: "/api/tools/reset_cart_limits", headers: { authorization: "Bearer " + token }, payload: {} })).statusCode).toBe(401);
    const reset = await tool("reset_cart_limits");
    expect(reset.json().request_limits).toMatchObject({ max_price_inr: null, exclude_allergens: [] });
    const profile = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(profile.json().profile).toMatchObject({ allergens: ["peanut"], default_budget_inr: 500 });
  });

  it("cookie writes need the CSRF header and a matching origin", async () => {
    const cookie = cookieOf(await app.inject({ method: "POST", url: "/api/auth/signup", payload: signupBody("a6@example.com") }));
    const noHeader = await app.inject({ method: "POST", url: "/api/tools/clear_cart", headers: { cookie }, payload: {} });
    expect(noHeader.statusCode).toBe(403);
    const evil = await app.inject({ method: "POST", url: "/api/tools/clear_cart", headers: { cookie, "x-twiggy-csrf": "1", origin: "https://evil.example" }, payload: {} });
    expect(evil.statusCode).toBe(403);
    const good = await app.inject({ method: "POST", url: "/api/tools/clear_cart", headers: { cookie, ...write }, payload: {} });
    expect(good.statusCode).toBe(200);
  });

  it("the profile cannot be patched to unknown fields; changes apply to the next safety check", async () => {
    const cookie = cookieOf(await app.inject({ method: "POST", url: "/api/auth/signup", payload: signupBody("a7@example.com") }));
    expect((await app.inject({ method: "PATCH", url: "/api/profile", headers: { cookie, ...write }, payload: { user_id: "usr_x" } })).statusCode).toBe(400);
    const up = await app.inject({ method: "PATCH", url: "/api/profile", headers: { cookie, ...write }, payload: { diet: "jain", allergens: ["Peanuts", "prawns"] } });
    const address = await app.inject({ method: "PATCH", url: "/api/profile", headers: { cookie, ...write }, payload: { address_line: "Updated address" } });
    expect(address.json().allergens_canonical).toEqual(up.json().allergens_canonical);
    expect(up.json()).toMatchObject({ diet: "jain", allergens_canonical: expect.arrayContaining(["peanut", "shellfish"]) });
  });
});

describe("preferences + eval-dashboard endpoints", () => {
  it("preferences need auth, never leak across users, and are strictly validated", async () => {
    expect((await app.inject({ method: "GET", url: "/api/preferences" })).statusCode).toBe(401);
    const a = cookieOf(await app.inject({ method: "POST", url: "/api/auth/signup", payload: signupBody("p1@example.com") }));
    const b = cookieOf(await app.inject({ method: "POST", url: "/api/auth/signup", payload: signupBody("p2@example.com") }));
    const up = await app.inject({ method: "PATCH", url: "/api/preferences", headers: { cookie: a, ...write }, payload: { favorite_cuisines: ["Biryani"], spice_preference: 3 } });
    expect(up.json().explicit).toMatchObject({ favorite_cuisines: ["Biryani"], spice_preference: 3 });
    expect((await app.inject({ method: "GET", url: "/api/preferences", headers: { cookie: b } })).json().explicit.favorite_cuisines).toEqual([]);
    expect((await app.inject({ method: "PATCH", url: "/api/preferences", headers: { cookie: a, ...write }, payload: { spice_preference: 9 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PATCH", url: "/api/preferences", headers: { cookie: a, ...write }, payload: { allergens: [] } })).statusCode).toBe(400);
  });

  it("/api/evals/latest serves stored artifacts only: 404 when nothing was recorded, never invented", async () => {
    // If a run is stored it must carry meta + metrics + cases; otherwise the honest answer is 404.
    const r = await app.inject({ method: "GET", url: "/api/evals/latest" });
    if (r.statusCode === 200) { const j = r.json(); expect(j.meta.run_id).toBeTruthy(); expect(j.metrics.headline).toBeTruthy(); expect(Array.isArray(j.cases)).toBe(true); }
    else expect(r.statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/evals/latest?run=../../etc/passwd" })).statusCode).toBe(400);
  });
  it.each(["latest", "baseline-run1-rescored", "adversarial", "holdout"])("serves the published %s report with its original cases", async run => {
    const response = await app.inject({ method: "GET", url: `/api/evals/latest?run=${run}` });
    expect(response.statusCode).toBe(200);
    const report = response.json();
    expect(report.meta.run_id).toBeTruthy();
    expect(report.cases.length).toBeGreaterThan(0);
    expect(report.metrics.headline).toBeDefined();
  });
});

describe("bonus endpoints: auth, CSRF and input validation", () => {
  it("groups and recommendations require authentication", async () => {
    for (const [m, u] of [["GET", "/api/groups"], ["POST", "/api/groups"], ["GET", "/api/groups/grp_abcdefghij"], ["GET", "/api/groups/join/grp_" + "a".repeat(32)], ["GET", "/api/recommendations/now"]] as const)
      expect((await app.inject({ method: m, url: u })).statusCode, `${m} ${u}`).toBe(401);
  });
  it("group writes need CSRF + origin, strict bodies and well-formed ids/tokens", async () => {
    const cookie = cookieOf(await app.inject({ method: "POST", url: "/api/auth/signup", payload: signupBody("g1@example.com") }));
    expect((await app.inject({ method: "POST", url: "/api/groups", headers: { cookie }, payload: { restaurant_id: "R005" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/groups", headers: { cookie, ...write }, payload: { restaurant_id: "R005", host_user_id: "usr_x" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/groups", headers: { cookie, ...write }, payload: { restaurant_id: "bogus" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/groups/join/not-a-token", headers: { cookie } })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/groups/join/grp_" + "z".repeat(32), headers: { cookie } })).statusCode).toBe(404);
    const rec = await app.inject({ method: "GET", url: "/api/recommendations/now?limit=3", headers: { cookie } });
    expect(rec.statusCode).toBe(200); expect(rec.json().picks.length).toBeLessThanOrEqual(3);
  });
});
