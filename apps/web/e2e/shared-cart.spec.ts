import { addFirstDish, expect, expectNoSeriousA11y, openFirstRestaurant, signUp, test, tool } from "./fixtures";

test.describe("shared cart link", () => {
  test("host shares the cart, a friend adds from the link, and the host sees it without refreshing", async ({ page, context, browser }) => {
    await signUp(context, { diet: "veg", allergens: [], budget: 100000 });
    await openFirstRestaurant(page);
    await addFirstDish(page);
    await page.locator("header").getByRole("button", { name: /^Open cart/ }).click();
    const drawer = page.getByRole("dialog", { name: "Your cart" });
    await expect(drawer.getByText("Want your friends to add items to your cart?")).toBeVisible();
    await drawer.getByRole("button", { name: "Generate invite link" }).click();
    await expect(drawer.getByRole("timer", { name: "Time left on link" })).toContainText(/Link open for 1[45]:\d\d/);
    const link = await drawer.getByLabel("Invite link", { exact: true }).inputValue();
    await expect(drawer.getByText("Waiting for friends to join…")).toBeVisible();
    await expectNoSeriousA11y(page, "shared cart drawer");

    const friendCtx = await browser.newContext();
    await signUp(friendCtx, { diet: "veg", allergens: [] });
    const friend = await friendCtx.newPage();
    await friend.goto(link);
    await friend.getByRole("button", { name: "Join group order" }).click();
    await expect(friend).toHaveURL(/\/groups\/grp_/);
    await friend.getByRole("button", { name: /^More / }).first().click();

    // host page is never reloaded; 8 s is well inside the 15 s polling fallback, so this is the live stream
    await expect(drawer.getByText("1 friend joined")).toBeVisible({ timeout: 8_000 });
    await expect(drawer.getByText("Choosing…")).toHaveCount(0, { timeout: 8_000 });
    await expect(page.getByRole("button", { name: /^Open cart, 2 items/ })).toBeAttached({ timeout: 8_000 });

    await drawer.getByRole("button", { name: "Checkout for everyone" }).click();
    await expect(page).toHaveURL(/\/checkout$/);
    const cart = await tool<{ items: { quantity: number }[] }>(context, "view_cart");
    expect(cart.body.items.reduce((s, i) => s + i.quantity, 0)).toBe(2);
    await friendCtx.close();
  });
});
