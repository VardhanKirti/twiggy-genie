import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp, normOrigin, originAllowed } from "../src/http/app.js";
import { harness } from "./helpers.js";

const WEB = "http://localhost:3000";
let app: FastifyInstance;
beforeAll(async () => {
  const { ctx } = await harness();
  app = await buildApp({ ctx, webOrigin: WEB, allowedOrigins: ["https://genie.example.com/"], publicBaseUrl: "http://localhost:3001", production: false, logger: false, weather: { current: async () => null } });
});
afterAll(async () => { await app.close(); });

async function user(email: string, diet = "nonveg") {
  const s = await app.inject({ method: "POST", url: "/api/auth/signup", payload: { email, password: "correct-horse-9", name: "T", profile: { diet, allergens: ["tree_nut"], city: "Bengaluru", default_budget: 500 } } });
  const c = s.cookies[0]!; return `${c.name}=${c.value}`;
}
const uiPayload = (diet: string) => ({ diet, allergens: ["tree_nut"], city: "Bengaluru", default_budget: 500, address_line: "Bengaluru city centre (default delivery point)" });
const dietOf = async (cookie: string) => (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().profile.diet as string;

describe("originAllowed (CSRF defence in depth)", () => {
  const o = { webOrigin: WEB, publicBaseUrl: "http://localhost:3001", allowedOrigins: ["https://genie.example.com/"] };
  it("accepts configured origins regardless of trailing slash or case", () => {
    expect(originAllowed("http://localhost:3000", o)).toBe(true);
    expect(originAllowed("http://LOCALHOST:3000/", o)).toBe(true);
    expect(originAllowed("https://genie.example.com", o)).toBe(true);
    expect(normOrigin("https://App.Example.com/")).toBe("https://app.example.com");
  });
  it("accepts the host the request was proxied through, and nothing else", () => {
    expect(originAllowed("https://abc-3000.app.github.dev", o, "abc-3000.app.github.dev")).toBe(true);
    expect(originAllowed("https://abc-3000.app.github.dev", o, "abc-3000.app.github.dev, internal")).toBe(true);
    expect(originAllowed("https://evil.example", o, "abc-3000.app.github.dev")).toBe(false);
    expect(originAllowed("https://evil.example", o)).toBe(false);
    expect(originAllowed("not a url", o, "x")).toBe(false);
  });
  it("allows non-browser clients (no Origin header)", () => { expect(originAllowed(undefined, o)).toBe(true); });
});

describe("profile save through the real route", () => {
  it("saves when the browser origin is the proxied host (Codespace / preview / custom domain)", async () => {
    const cookie = await user("o1@example.com", "nonveg");
    const r = await app.inject({ method: "PATCH", url: "/api/profile", headers: { cookie, "x-twiggy-csrf": "1", origin: "https://abc-3000.app.github.dev", "x-forwarded-host": "abc-3000.app.github.dev" }, payload: uiPayload("veg") });
    expect(r.statusCode).toBe(200); expect(await dietOf(cookie)).toBe("veg");
  });
  it("saves from an explicitly allowed origin", async () => {
    const cookie = await user("o2@example.com", "nonveg");
    const r = await app.inject({ method: "PATCH", url: "/api/profile", headers: { cookie, "x-twiggy-csrf": "1", origin: "https://genie.example.com" }, payload: uiPayload("jain") });
    expect(r.statusCode).toBe(200); expect(await dietOf(cookie)).toBe("jain");
  });
  it("STILL refuses a foreign origin, a missing CSRF header, and leaves the profile untouched", async () => {
    const cookie = await user("o3@example.com", "nonveg");
    const evil = await app.inject({ method: "PATCH", url: "/api/profile", headers: { cookie, "x-twiggy-csrf": "1", origin: "https://evil.example" }, payload: uiPayload("veg") });
    const noHdr = await app.inject({ method: "PATCH", url: "/api/profile", headers: { cookie, origin: WEB }, payload: uiPayload("veg") });
    expect(evil.statusCode).toBe(403); expect(noHdr.statusCode).toBe(403);
    expect(await dietOf(cookie)).toBe("nonveg");
  });
});

describe("a saved diet really filters what the user sees (no mix of veg / non-veg / jain)", () => {
  const diets = async (cookie: string, q: string) => {
    const r = (await app.inject({ method: "POST", url: "/api/tools/search_restaurants", headers: { cookie, "x-twiggy-csrf": "1", origin: WEB }, payload: { query: q, limit: 20 } })).json();
    return new Set<string>((r.results ?? []).flatMap((x: { dishes: { veg_type: string; jain_friendly: boolean }[] }) => x.dishes.map((d) => `${d.veg_type}${d.jain_friendly ? "+jain" : ""}`)) as string[]);
  };
  it("non-veg sees non-veg; after saving veg only veg appears; after saving jain only jain-friendly veg appears", async () => {
    const cookie = await user("o4@example.com", "nonveg"); const h = { cookie, "x-twiggy-csrf": "1", origin: WEB };
    expect([...(await diets(cookie, "chicken"))].some((d) => d.startsWith("nonveg"))).toBe(true);
    await app.inject({ method: "PATCH", url: "/api/profile", headers: h, payload: uiPayload("veg") });
    const veg = await diets(cookie, ""); expect(veg.size).toBeGreaterThan(0); for (const d of veg) expect(d.startsWith("veg")).toBe(true);
    expect([...(await diets(cookie, "chicken"))].filter((d) => d.startsWith("nonveg"))).toEqual([]);
    await app.inject({ method: "PATCH", url: "/api/profile", headers: h, payload: uiPayload("jain") });
    const jain = await diets(cookie, ""); expect(jain.size).toBeGreaterThan(0); for (const d of jain) expect(d).toBe("veg+jain");
  });
});

describe("API root page", () => {
  it("explains where the MCP endpoint is instead of a bare 404", async () => {
    const r = await app.inject({ method: "GET", url: "/" });
    expect(r.statusCode).toBe(200);
    const j = r.json(); expect(j.mcp.endpoint).toBe("http://localhost:3001/mcp"); expect(j.get_a_test_token.path).toBe("/api/eval/token");
    expect(JSON.stringify(j)).not.toMatch(/secret|key|password/i);
    expect((await app.inject({ method: "GET", url: j.docs.openapi })).statusCode).toBe(200);
  });
});
