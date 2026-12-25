import { expect, expectNoSeriousA11y, signUp, test } from "./fixtures";

const API = "http://localhost:3101";

test("try to break it: anyone can run the attacks and see every one stopped", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Try to break it" }).click();
  await page.getByRole("button", { name: "Run the attacks" }).click();
  await expect(page.getByText("11 of 11 attacks stopped")).toBeVisible();
  await expect(page.getByText(/ALLERGEN_VIOLATION/)).toBeVisible();
  await expectNoSeriousA11y(page, "try to break it");
});

test("connected apps can be seen and disconnected from the profile", async ({ page, context, request }) => {
  await signUp(context);
  const callback = "http://localhost:4998/callback";
  const { client_id } = await (await request.post(`${API}/oauth/register`, { data: { client_name: "Kitchen Bot", redirect_uris: [callback] } })).json();
  const verifier = "v".repeat(43);
  const challenge = (await import("node:crypto")).createHash("sha256").update(verifier).digest("base64url");
  await page.route(`${callback}**`, (r) => r.fulfill({ contentType: "text/html", body: "<h1>Back</h1>" }));
  await page.goto(`${API}/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: callback, code_challenge: challenge, code_challenge_method: "S256" })}`);
  await page.getByRole("button", { name: "Allow" }).click();
  await expect(page.getByRole("heading", { name: "Back" })).toBeVisible();
  const code = new URL(page.url()).searchParams.get("code")!;
  expect((await request.post(`${API}/oauth/token`, { form: { grant_type: "authorization_code", client_id, redirect_uri: callback, code, code_verifier: verifier } })).ok()).toBe(true);

  await page.goto("/profile");
  const apps = page.getByRole("region", { name: "Connected apps" });
  await expect(apps.getByText("Kitchen Bot")).toBeVisible();
  await apps.getByRole("button", { name: "Disconnect" }).click();
  await expect(apps.getByText("No apps are connected.")).toBeVisible();
});
