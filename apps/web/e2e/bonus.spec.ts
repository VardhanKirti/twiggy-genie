import { expect, expectNoSeriousA11y, signUp, test, tool, WEB_ORIGIN } from "./fixtures";
import type { BrowserContext } from "@playwright/test";

interface MenuDish { dish_id: string; name: string; veg_type: string; allergens: string[]; orderable: boolean }

/** An open Bengaluru restaurant with a non-veg dish (host-orderable) and peanut-free veg dishes (guest-orderable). */
async function pickRestaurant(host: BrowserContext) {
  const list = (await (await host.request.get("/api/catalog/restaurants?city=Bengaluru")).json()) as { restaurants: { restaurant_id: string; is_open: boolean }[] };
  for (const r of list.restaurants.filter((x) => x.is_open)) {
    const { body } = await tool<{ menu: MenuDish[] }>(host, "get_menu", { restaurant_id: r.restaurant_id });
    const nonveg = body.menu.some((d) => d.veg_type === "nonveg" && d.orderable);
    const veg = body.menu.filter((d) => d.veg_type === "veg" && d.orderable && !d.allergens.includes("peanut")).length >= 1;
    if (nonveg && veg) return r.restaurant_id;
  }
  throw new Error("no suitable restaurant in dataset");
}

test.describe("time-of-day greeting", () => {
  test("home greets by name and time of day, and Yes opens that meal across restaurants", async ({ page, context }) => {
    await signUp(context, { diet: "nonveg", allergens: [] });
    await page.goto("/");
    const card = page.getByRole("region", { name: /^It.s a \w+ (morning|afternoon|evening|night), E2E\.$/ });
    await expect(card).toBeVisible();
    await expect(card.getByText(/Would you like me to show ((breakfast|lunch|dinner) items|evening snacks|late-night bites)\?/)).toBeVisible();
    await expect(card).not.toContainText(/\d{1,2}:\d{2}/); // no clock
    await expectNoSeriousA11y(page, "home with greeting");
    await card.getByRole("button", { name: "Yes, show me" }).click();
    await expect(page).toHaveURL(/\/meals\?m=(breakfast|lunch|snacks|dinner|late_night)$/);
    await expect(page.getByRole("link", { name: "Full menu" }).nth(1)).toBeVisible(); // more than one restaurant
    for (const [tab, url] of [["breakfast", "breakfast"], ["late-night bites", "late_night"], ["dinner", "dinner"]] as const) {
      await page.getByRole("button", { name: tab }).click();
      await expect(page).toHaveURL(new RegExp(`m=${url}$`));
      await expect(page.getByRole("link", { name: "Full menu" }).first()).toBeVisible();
    }
    await expectNoSeriousA11y(page, "meals page");
    await page.goto("/");
    await page.getByRole("button", { name: "Not now" }).click();
    await expect(card).toHaveCount(0);
  });
});

test.describe("group ordering", () => {
  test("host + guest: shared-meal safety, live board, host-only checkout, placed for everyone", async ({ browser, page, context }) => {
    await signUp(context, { diet: "nonveg", allergens: [], budget: 100000 });
    const rid = await pickRestaurant(context);
    await page.goto(`/r/${rid}`);
    await page.getByRole("button", { name: "Order together" }).click();
    await expect(page).toHaveURL(/\/groups\/grp_/);
    const groupPath = new URL(page.url()).pathname;
    const invite = await page.getByLabel("Invite link").inputValue();
    expect(invite).toMatch(/\/g\/grp_/);

    // guest: vegetarian + peanut allergy, in a separate browser context
    const gctx = await browser.newContext({ baseURL: WEB_ORIGIN }); const gpage = await gctx.newPage();
    await signUp(gctx, { diet: "veg", allergens: ["peanut"] });
    await gpage.goto(new URL(invite).pathname);
    await expect(gpage.getByRole("heading", { name: /Join .*group order/ })).toBeVisible();
    await expect(gpage.getByText(/Other members never see your allergens/)).toBeVisible();
    await gpage.getByRole("button", { name: "Join group order" }).click();
    await expect(gpage).toHaveURL(/\/groups\/grp_/);
    // guest's list only offers dishes safe for the guest; add one
    await gpage.getByRole("button", { name: /^More / }).first().click();
    await expect(gpage.getByLabel("1 selected")).toBeVisible();
    await expectNoSeriousA11y(gpage, "group page");

    // host sees the guest's choice live (polling) and cannot add a non-veg dish: unsafe for the guest
    await expect(page.getByRole("complementary", { name: "Group summary" }).getByText(/× /).first()).toBeVisible({ timeout: 15_000 });
    const unsafe = page.locator("li", { has: page.locator('svg[aria-label="Non-vegetarian"]') }).first();
    await expect(unsafe).toContainText("Not safe for everyone here", { timeout: 20_000 });
    await expect(unsafe.getByRole("button", { name: /^More / })).toHaveCount(0);
    await expect(unsafe.locator("p").last()).not.toContainText(/peanut|allerg|vegetarian/i); // never reveals whose rule blocked it

    // host adds a safe dish, then finalizes → normal checkout → place
    await page.locator("li", { has: page.locator('svg[aria-label="Vegetarian"], svg[aria-label="Vegetarian, Jain-friendly"]') }).first().getByRole("button", { name: /^More / }).click();
    await page.getByRole("button", { name: /Finalize/ }).click();
    await expect(page).toHaveURL(/\/checkout/);
    await expect(page.getByRole("region", { name: "Order Safety Receipt" })).toBeVisible();
    await page.getByRole("button", { name: /^Place order/ }).click();
    await expect(page).toHaveURL(/\/orders\/ord_/);

    // the guest sees the group as placed but cannot open the host's order
    await gpage.reload();
    await expect(gpage.getByText("The host placed the order")).toBeVisible({ timeout: 15_000 });
    await expect(gpage.getByRole("button", { name: /Finalize/ })).toHaveCount(0);
    await page.goto(groupPath);
    await expect(page.getByRole("link", { name: "Track the order" })).toBeVisible();
    await gctx.close();
  });

  test("strangers can't open a group; rotating the invite kills the old link", async ({ browser, page, context }) => {
    await signUp(context, { diet: "nonveg", allergens: [] });
    const rid = await pickRestaurant(context);
    await page.goto(`/r/${rid}`);
    await page.getByRole("button", { name: "Order together" }).click();
    await expect(page).toHaveURL(/\/groups\/grp_/);
    const groupPath = new URL(page.url()).pathname;
    const oldInvite = await page.getByLabel("Invite link").inputValue();
    await page.getByRole("button", { name: "New 15-minute link" }).click();
    await expect(page.getByLabel("Invite link")).not.toHaveValue(oldInvite);

    const other = await browser.newContext({ baseURL: WEB_ORIGIN }); const op = await other.newPage();
    await signUp(other, { diet: "nonveg", allergens: [] });
    await op.goto(groupPath);
    await expect(op.getByRole("heading", { name: "Group not found" })).toBeVisible();
    await op.goto(new URL(oldInvite).pathname);
    await expect(op.getByRole("heading", { name: "This invite isn't valid" })).toBeVisible();
    await op.goto(new URL(await page.getByLabel("Invite link").inputValue()).pathname);
    await expect(op.getByRole("button", { name: "Join group order" })).toBeVisible();
    await other.close();
  });
});
