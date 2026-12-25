import { createHash, randomBytes } from "node:crypto";
import { expect, expectNoSeriousA11y, signUp, test } from "./fixtures";

const API = "http://localhost:3101";
const CALLBACK = "http://localhost:4999/callback"; // stands in for the assistant; intercepted by the browser

test("connecting an assistant: log in, review, allow, get a working token", async ({ page, request }) => {
  const email = `oauth.${Date.now()}@example.com`;
  const reg = await request.post(`${API}/oauth/register`, { data: { client_name: "My Assistant", redirect_uris: [CALLBACK] } });
  const { client_id } = await reg.json();
  const verifier = randomBytes(32).toString("base64url");
  const q = new URLSearchParams({ response_type: "code", client_id, redirect_uri: CALLBACK, state: "abc", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" });
  await page.route(`${CALLBACK}**`, (r) => r.fulfill({ contentType: "text/html", body: "<h1>Back in the assistant</h1>" }));

  await page.goto(`${API}/oauth/authorize?${q}`);
  await expect(page.getByRole("heading", { name: "Log in to connect your assistant" })).toBeVisible();
  await page.getByRole("button", { name: "Log in" }).click();
  // A new visitor creates an account and is brought back to the same request.
  await page.getByRole("link", { name: "Create an account" }).click();
  await page.getByLabel("Name").fill("Oauth User");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel(/^Password/).fill("correct-horse-9");
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.getByRole("heading", { name: "Connect an app to your account?" })).toBeVisible();
  await expect(page.getByText("“My Assistant”")).toBeVisible();
  await expect(page.getByText("localhost:4999")).toBeVisible();
  await expectNoSeriousA11y(page, "oauth consent");
  await page.getByRole("button", { name: "Allow" }).click();
  await expect(page.getByRole("heading", { name: "Back in the assistant" })).toBeVisible();

  const back = new URL(page.url());
  expect(back.searchParams.get("state")).toBe("abc");
  const token = await request.post(`${API}/oauth/token`, { form: { grant_type: "authorization_code", client_id, redirect_uri: CALLBACK, code: back.searchParams.get("code")!, code_verifier: verifier } });
  expect(token.ok()).toBe(true);
  expect((await token.json()).access_token).toMatch(/^tg_/);
});

for (const next of ["//example.org/phish", "/%09/example.org", "/%5Cexample.org", "/.//example.org"])
  test(`a crafted next parameter (${next}) cannot send a visitor to another site`, async ({ page, context }) => {
    const { email } = await signUp(context);
    await context.clearCookies();
    await page.goto(`/login?next=${next}`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("correct-horse-9");
    await page.getByRole("button", { name: "Log in" }).click();
    await expect(page.getByRole("heading", { name: /What are you craving/ })).toBeVisible();
    expect(new URL(page.url()).hostname).toBe("localhost");
  });
