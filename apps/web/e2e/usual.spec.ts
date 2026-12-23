import { addFirstDish, expect, expectNoSeriousA11y, openFirstRestaurant, signUp, test } from "./fixtures";

const heading = /^Your usual from .+\?$/;

test.describe("usual-order prompt on the home screen", () => {
  test("is absent without past orders, appears after one, and Yes opens that restaurant", async ({ page, context }) => {
    await signUp(context, { diet: "veg", allergens: [], budget: 5000 });
    const loaded = page.waitForResponse((r) => r.url().includes("/api/preferences") && r.ok());
    await page.goto("/");
    await loaded;
    await expect(page.getByRole("heading", { name: heading })).toHaveCount(0);

    await openFirstRestaurant(page);
    const restaurantPath = new URL(page.url()).pathname;
    await addFirstDish(page);
    await page.goto("/checkout");
    await page.getByRole("button", { name: /^Place order/ }).click();
    await expect(page).toHaveURL(/\/orders\/ord_/);

    await page.goto("/");
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    await expectNoSeriousA11y(page, "home with usual prompt");
    await page.getByRole("region", { name: heading }).getByRole("button", { name: "Yes, show me" }).click();
    await expect(page).toHaveURL(new RegExp(restaurantPath + "$"));
    await expect(page.getByRole("button", { name: /^Open cart, 0/ }).first()).toBeAttached(); // opening it added nothing

    await page.goto("/");
    await page.getByRole("region", { name: heading }).getByRole("button", { name: "Not now" }).click();
    await expect(page.getByRole("heading", { name: heading })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("heading", { level: 2, name: /restaurants in/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: heading })).toHaveCount(0);
  });
});
