import { afterAll, beforeAll, expect, it } from "vitest";
import { buildApp } from "../src/http/app.js";
import { harness } from "./helpers.js";

let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => {
  const { ctx } = await harness();
  app = await buildApp({ ctx, webOrigin: "http://web.test", publicBaseUrl: "http://api.test", production: false, logger: false, rateLimitMax: 100_000 });
});
afterAll(async () => { await app.close(); });

it("limits password guessing per account, even when the caller fakes its address", async () => {
  await app.inject({ method: "POST", url: "/api/auth/signup", payload: { email: "guess@example.test", password: "password-123", name: "Ira", profile: { diet: "veg", allergens: [], city: "Pune" } } });
  const guess = (i: number, password = "wrong-password") => app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-forwarded-for": `10.0.0.${i}` }, payload: { email: "guess@example.test", password } });
  for (let i = 0; i < 10; i++) expect((await guess(i)).statusCode).toBe(401);
  expect((await guess(11)).statusCode).toBe(429);
  expect((await guess(12, "password-123")).statusCode).toBe(429);
});
