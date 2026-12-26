import AxeBuilder from "@axe-core/playwright";
import { expect, test as base, type BrowserContext, type Page } from "@playwright/test";

export const WEB_ORIGIN = process.env.TWIGGY_E2E_WEB ?? "http://localhost:3100";
export const API_ORIGIN = process.env.TWIGGY_E2E_API ?? "http://localhost:3101";

let n = 0;
export const uniqueEmail = () => `e2e.${Date.now()}.${++n}@example.com`;
export interface Signup { diet?: string; allergens?: string[]; city?: string; budget?: number }

/** Creates an account through the real signup API; the httpOnly session cookie lands in the browser context. */
export async function signUp(ctx: BrowserContext, o: Signup = {}) {
  const email = uniqueEmail();
  const post = () => {
    return ctx.request.post("/api/auth/signup", {
      data: { email, password: "correct-horse-9", name: "E2E User", profile: { diet: o.diet ?? "veg", allergens: o.allergens ?? ["peanut"], city: o.city ?? "Bengaluru", ...(o.budget ? { default_budget: o.budget } : {}) } },
    });
  };
  let r = await post();
  // Signup is rate limited (20 a minute) and the whole suite can outrun it: wait it out rather than weaken the limit.
  if (r.status() === 429) {
    const wait = Number(r.headers()["retry-after"] ?? 60) + 1;
    base.setTimeout(base.info().timeout + wait * 1000);
    await new Promise((done) => setTimeout(done, wait * 1000));
    r = await post();
  }
  expect(r.status()).toBe(201);
  return { email };
}

export const tool = async <T = Record<string, unknown>>(ctx: BrowserContext, name: string, args: Record<string, unknown> = {}) => {
  const r = await ctx.request.post(`/api/tools/${name}`, { data: args, headers: { "x-twiggy-csrf": "1", origin: WEB_ORIGIN } });
  return { status: r.status(), body: (await r.json()) as T };
};

/** Opens the first open restaurant from the home page and returns its URL path. */
export async function openFirstRestaurant(page: Page) {
  await page.goto("/");
  const first = page.locator('a[href^="/r/"]').first();
  await first.waitFor();
  await first.click();
  await expect(page.getByRole("heading", { level: 2, name: /^Menu/ })).toBeVisible();
}

export async function addFirstDish(page: Page) {
  const add = page.getByRole("button", { name: /^Add .* to cart$/ }).first();
  await add.click();
  await expect(page.getByRole("button", { name: /^Open cart, [1-9]/ })).toBeVisible();
}

export async function expectNoSeriousA11y(page: Page, label: string) {
  const res = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  const bad = res.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 2).map((x) => x.target.join(" ")).join(" | ")}`), `a11y on ${label}`).toEqual([]);
}
export { base as test, expect };
