import { addFirstDish, expect, expectNoSeriousA11y, openFirstRestaurant, signUp, test, tool } from "./fixtures";

test.describe("access control", () => {
  test("logged-out visitors browse restaurants but are sent to log in for menus, checkout and orders", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: /Dinner that follows/ })).toBeVisible();
    await expect(page.locator('a[href^="/r/"]').first()).toBeVisible();
    await page.goto("/r/R031");
    await expect(page.getByRole("heading", { name: "Log in to see the menu" })).toBeVisible();
    await page.goto("/checkout");
    await expect(page.getByRole("heading", { name: "Log in to check out" })).toBeVisible();
    await page.goto("/orders");
    await expect(page.getByRole("heading", { name: "Log in to see your orders" })).toBeVisible();
  });

  test("the UI signup form creates an account and applies the diet and allergen rules", async ({ page }) => {
    await page.goto("/signup");
    await page.getByLabel("Name").fill("Form User");
    await page.getByLabel("Email").fill(`form.${Date.now()}@example.com`);
    await page.getByLabel(/^Password/).fill("correct-horse-9");
    await page.getByRole("radio", { name: /Jain/ }).check();
    await page.getByRole("button", { name: "peanut", exact: true }).click();
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("heading", { name: /What are you craving/ })).toBeVisible();
    const passport = page.getByRole("region", { name: "Constraint Passport" });
    await expect(passport.getByText("Jain", { exact: true })).toBeVisible();
    await expect(passport.getByText("No peanut")).toBeVisible();
  });

  test("wrong password shows one generic error", async ({ page, context }) => {
    const { email } = await signUp(context);
    await context.clearCookies();
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("not-the-password");
    await page.getByRole("button", { name: "Log in" }).click();
    await expect(page.locator("[role=alert]", { hasText: "Wrong email or password" })).toBeVisible();
  });
});

test.describe("safe ordering", () => {
  test("blocked dishes explain why and cannot be added; eligible ones can", async ({ page, context }) => {
    await signUp(context, { diet: "veg", allergens: ["peanut"] });
    await openFirstRestaurant(page);
    await page.getByRole("button", { name: /^Show all/ }).click();
    const blocked = page.locator("article", { hasText: /Contains your allergen|Not in your diet/ }).first();
    await expect(blocked).toBeVisible();
    await expect(blocked.getByRole("button", { name: /^Add/ })).toHaveCount(0);
    await addFirstDish(page);
  });

  test("full journey: add → review with safety receipt → place → live tracking reaches Delivered", async ({ page, context }) => {
    await signUp(context, { diet: "veg", allergens: ["peanut"], budget: 5000 });
    await openFirstRestaurant(page);
    await addFirstDish(page);
    await page.getByRole("link", { name: "Review order" }).click();
    await expect(page.getByRole("heading", { name: "Review your order" })).toBeVisible();
    const receipt = page.getByRole("region", { name: "Order Safety Receipt" });
    await expect(receipt.getByText("Diet check")).toBeVisible();
    await expect(receipt.getByText(/None of the dishes list peanut/)).toBeVisible();
    await expect(page.getByText(/no real food is ordered/i).first()).toBeVisible();
    await expectNoSeriousA11y(page, "checkout");
    await page.getByRole("button", { name: /^Place order/ }).click();
    await expect(page).toHaveURL(/\/orders\/ord_/);
    await expect(page.getByText("simulated").first()).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Delivered", { timeout: 80_000 });
    await expect(page.getByText("Live updates on")).toHaveCount(0); // stream closes at a terminal state
    // history + learned preferences come from the real order
    await page.goto("/orders");
    await expect(page.getByText("Delivered").first()).toBeVisible();
    await page.goto("/profile");
    await expect(page.getByText(/Based on 1 order/)).toBeVisible();
  });

  test("live tracking really streams: the status advances faster than the 15 s polling fallback", async ({ page, context }) => {
    await signUp(context, { diet: "veg", allergens: [], budget: 5000 });
    await openFirstRestaurant(page);
    await addFirstDish(page);
    await page.goto("/checkout");
    await page.getByRole("button", { name: /^Place order/ }).click();
    await expect(page).toHaveURL(/\/orders\/ord_/);
    await expect(page.getByText("Live updates on")).toBeVisible({ timeout: 5_000 });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Preparing your food|Out for delivery/, { timeout: 12_000 });
  });

  test("an order above ₹2,000 needs the extra confirmation before the button works", async ({ page, context }) => {
    await signUp(context, { diet: "nonveg", allergens: [], budget: 500 });
    await openFirstRestaurant(page);
    await addFirstDish(page);
    const cart = (await tool<{ items: { dish_id: string; unit_price_inr: number }[] }>(context, "view_cart")).body;
    const line = cart.items[0]!; const qty = Math.min(25, Math.ceil(2100 / line.unit_price_inr));
    expect((await tool(context, "update_cart_item", { dish_id: line.dish_id, quantity: qty })).status).toBe(200);
    await page.goto("/checkout");
    const place = page.getByRole("button", { name: /^Place order/ });
    await expect(place).toBeDisabled();
    const boxes = page.getByRole("group", { name: "Extra confirmation needed" }).getByRole("checkbox");
    await expect(boxes).toHaveCount(2);
    await boxes.nth(0).check();
    await expect(place).toBeDisabled(); // both acknowledgements are required
    await boxes.nth(1).check();
    await expect(place).toBeEnabled();
  });

  test("a placed order can be cancelled while the kitchen hasn't started", async ({ page, context }) => {
    await signUp(context, { diet: "veg", allergens: [], budget: 5000 });
    await openFirstRestaurant(page);
    await addFirstDish(page);
    await page.goto("/checkout");
    await page.getByRole("button", { name: /^Place order/ }).click();
    await page.getByRole("button", { name: "Cancel order" }).click();
    await page.getByRole("button", { name: "Yes, cancel" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Cancelled");
    await expect(page.getByRole("button", { name: "Cancel order" })).toHaveCount(0);
  });

  test("switching restaurants asks before emptying the cart", async ({ page, context }) => {
    await signUp(context, { diet: "nonveg", allergens: [] });
    await openFirstRestaurant(page);
    await addFirstDish(page);
    const first = new URL(page.url()).pathname;
    await page.goto("/");
    const other = page.locator('a[href^="/r/"]').nth(1);
    const href = await other.getAttribute("href"); expect(href).not.toBe(first);
    await other.click();
    await page.getByRole("button", { name: /^Add .* to cart$/ }).first().click();
    await expect(page.getByRole("dialog", { name: "Start a new cart?" })).toBeVisible();
    await page.getByRole("button", { name: "Keep current cart" }).click();
    const cart = (await tool<{ restaurant: { restaurant_id: string } }>(context, "view_cart")).body;
    expect(first).toContain(cart.restaurant.restaurant_id);
  });
});

test.describe("isolation", () => {
  test("another user cannot open or cancel someone else's order", async ({ browser, page, context }) => {
    await signUp(context, { diet: "veg", allergens: [], budget: 5000 });
    await openFirstRestaurant(page);
    await addFirstDish(page);
    await page.goto("/checkout");
    await page.getByRole("button", { name: /^Place order/ }).click();
    await expect(page).toHaveURL(/\/orders\/ord_/);
    const orderPath = new URL(page.url()).pathname; const orderId = orderPath.split("/").pop()!;

    const ctxB = await browser.newContext({ baseURL: "http://localhost:3100" }); const pageB = await ctxB.newPage();
    await signUp(ctxB, { diet: "nonveg", allergens: [] });
    await pageB.goto(orderPath);
    await expect(pageB.getByRole("heading", { name: "Order not found" })).toBeVisible();
    expect((await tool(ctxB, "cancel_order", { order_id: orderId })).status).toBe(404);
    expect((await ctxB.request.get(`/api/orders/${orderId}/stream`)).status()).toBe(404);
    await ctxB.close();
  });
});

test.describe("responsive + accessibility", () => {
  test("home page and login have no serious accessibility violations", async ({ page, context }) => {
    await page.goto("/login"); await expectNoSeriousA11y(page, "login");
    await page.goto("/"); await expect(page.locator('a[href^="/r/"]').first()).toBeVisible(); await expectNoSeriousA11y(page, "home (logged out)");
    await signUp(context); await page.goto("/"); await expect(page.getByRole("heading", { name: /What are you craving/ })).toBeVisible(); await expectNoSeriousA11y(page, "home (logged in)");
  });

  test("mobile: sticky cart bar opens the cart drawer; no horizontal scroll", async ({ page, context }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await signUp(context, { diet: "veg", allergens: [] });
    await openFirstRestaurant(page);
    await addFirstDish(page);
    const bar = page.getByRole("button", { name: /item.* · / });
    await expect(bar).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await bar.click();
    await expect(page.getByRole("dialog", { name: "Your cart" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Review order" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Your cart" })).toBeHidden();
  });

  test("keyboard: skip link and focus visible on first tab", async ({ page }) => {
    await page.goto("/login");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  });
});
