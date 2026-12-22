import { expect, expectNoSeriousA11y, signUp, test, addFirstDish, openFirstRestaurant } from "./fixtures";
import type { Page } from "@playwright/test";
import { mkdirSync } from "node:fs";

/**
 * Tablet pass: every main page at portrait (768) and landscape (1024) tablet widths.
 * Hard failures: sideways scroll, anything clipped past the viewport, WCAG 2.2 target size < 24px, serious axe violations.
 * Reported (not failed): interactive targets under 44px (touch guidance), so they stay visible without making the suite flaky.
 */
const SIZES = [{ w: 768, h: 1024, name: "portrait" }, { w: 1024, h: 768, name: "landscape" }];
const SHOTS = "test-results/tablet";

async function audit(page: Page, label: string) {
  await page.waitForLoadState("networkidle");
  const r = await page.evaluate(() => {
    const vw = window.innerWidth;
    const vis = (e: Element) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return b.width > 0 && b.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
    const name = (e: Element) => `${e.tagName.toLowerCase()}${e.id ? "#" + e.id : ""}[${(e.getAttribute("aria-label") ?? e.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 28)}]`;
    const overflow = [...document.querySelectorAll("body *")].filter((e) => vis(e) && e.getBoundingClientRect().right > vw + 1 && !e.closest("[aria-hidden=true]") && !e.closest(".skip-link")).slice(0, 6).map(name);
    const targets = [...document.querySelectorAll("a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button]")]
      .filter((e) => vis(e) && !e.closest(".skip-link") && !(e instanceof HTMLInputElement && (e.type === "checkbox" || e.type === "radio")) && !(e.tagName === "A" && e.closest("p, li") && getComputedStyle(e).display === "inline"))
      .map((e) => ({ n: name(e), w: Math.round(e.getBoundingClientRect().width), h: Math.round(e.getBoundingClientRect().height) }));
    return { sideways: document.documentElement.scrollWidth > vw, overflow, tiny: targets.filter((t) => t.w < 24 || t.h < 24), small: targets.filter((t) => (t.w < 44 || t.h < 44) && t.w >= 24 && t.h >= 24).slice(0, 8) };
  });
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${label}.png`, fullPage: false });
  if (r.small.length) console.log(`TARGETS<44 ${label}: ${r.small.map((t) => `${t.n} ${t.w}x${t.h}`).join("; ")}`);
  expect.soft(r.sideways, `${label}: horizontal scroll`).toBe(false);
  expect.soft(r.overflow, `${label}: elements past the viewport edge`).toEqual([]);
  expect.soft(r.tiny, `${label}: targets under 24px (WCAG 2.5.8)`).toEqual([]);
  await expectNoSeriousA11y(page, label);
}

const genieStream = (events: object[]) => events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join("");

for (const s of SIZES) {
  test.describe(`tablet ${s.name} ${s.w}x${s.h}`, () => {
    test.use({ viewport: { width: s.w, height: s.h } });

    test("public pages", async ({ page }) => {
      for (const [path, label] of [["/", "home-out"], ["/login", "login"], ["/signup", "signup"]] as const) { await page.goto(path); await audit(page, `${label}-${s.name}`); }
    });

    test("signed-in shopping flow", async ({ page, context }) => {
      await signUp(context, { diet: "nonveg", allergens: [], budget: 5000 });
      await page.goto("/"); await expect(page.getByRole("region", { name: /^Good for / })).toBeVisible(); await audit(page, `home-in-${s.name}`);
      await openFirstRestaurant(page); await audit(page, `menu-${s.name}`);
      await addFirstDish(page);
      await page.locator("header").getByRole("button", { name: /^Open cart/ }).click(); await expect(page.getByRole("dialog")).toBeVisible(); await audit(page, `cart-drawer-${s.name}`);
      await page.keyboard.press("Escape");
      await page.goto("/checkout"); await expect(page.getByRole("region", { name: "Order Safety Receipt" })).toBeVisible(); await audit(page, `checkout-${s.name}`);
      await page.getByRole("button", { name: /^Place order/ }).click(); await expect(page).toHaveURL(/\/orders\/ord_/); await expect(page.getByText("Live updates on")).toBeVisible();
      await audit(page, `tracking-${s.name}`);
      await page.goto("/orders"); await expect(page.getByRole("heading", { name: "Your orders" })).toBeVisible(); await audit(page, `orders-${s.name}`);
      await page.goto("/profile"); await expect(page.getByRole("heading", { name: "Profile" })).toBeVisible(); await audit(page, `profile-${s.name}`);
      await page.goto("/dev/evals"); await audit(page, `evals-${s.name}`);
    });

    test("genie chat and group order", async ({ page, context }) => {
      await signUp(context, { diet: "nonveg", allergens: [], budget: 5000 });
      const ev = [{ type: "start", conversation_id: "c", turn_id: "t" }, { type: "route", route: "order", constraints: { diet: "nonveg", maxPriceInr: 300, minSpice: 3 } }, { type: "tool", name: "search_restaurants", status: "ok", ms: 40, summary: "5 eligible dishes" }, { type: "text", delta: "Test Paneer Tikka fits your constraints." },
        { type: "candidates", results: { city: "Bengaluru", applied_constraints: { diet: "nonveg", allergens: [], unrecognised_allergens: [] }, eligible_dish_count: 1, filtered_out: {}, results: [{ restaurant_id: "R005", name: "Test Kitchen", cuisine: "North Indian", rating: 4.4, price_band: 2, is_open: true, distance_km: 2.1, dishes: [{ dish_id: "D0001", name: "Test Paneer Tikka", price_inr: 240, veg_type: "veg", jain_friendly: false, spice_level: 3, allergens: [], prep_minutes: 15, rating: 4.4, eta_minutes: 28 }] }] } },
        { type: "done", turn_id: "t", route: "order", latency_ms: 10, first_token_ms: 5, tools: [], text: "x" }];
      await page.route("**/api/genie/chat", (r) => r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: genieStream(ev) }));
      await page.goto("/genie"); await audit(page, `genie-empty-${s.name}`);
      await page.getByLabel("Message Genie").fill("spicy"); await page.keyboard.press("Enter");
      await expect(page.getByRole("region", { name: "Options Genie found" })).toBeVisible(); await audit(page, `genie-reply-${s.name}`);

      const list = (await (await context.request.get("/api/catalog/restaurants?city=Bengaluru")).json()) as { restaurants: { restaurant_id: string; is_open: boolean }[] };
      const rid = list.restaurants.find((x) => x.is_open)!.restaurant_id;
      const g = await context.request.post("/api/groups", { data: { restaurant_id: rid }, headers: { "x-twiggy-csrf": "1", origin: "http://localhost:3100" } });
      expect(g.status()).toBe(201); const gid = ((await g.json()) as { group_id: string }).group_id;
      await page.goto(`/groups/${gid}`); await expect(page.getByRole("complementary", { name: "Group summary" })).toBeVisible(); await audit(page, `group-${s.name}`);
    });
  });
}
