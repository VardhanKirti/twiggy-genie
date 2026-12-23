import { expect, signUp, test, tool } from "./fixtures";
import type { BrowserContext, Page } from "@playwright/test";

interface Dish { dish_id: string; name: string; orderable: boolean }
interface Place { id: string; name: string; dishes: Dish[] }

/** Two open restaurants in the user's city with at least two orderable dishes each. */
async function twoPlaces(ctx: BrowserContext) {
  const list = (await (await ctx.request.get("/api/catalog/restaurants?city=Bengaluru")).json()) as { restaurants: { restaurant_id: string; name: string; is_open: boolean }[] };
  const out: Place[] = [];
  for (const r of list.restaurants.filter((x) => x.is_open)) {
    const { body } = await tool<{ menu: Dish[] }>(ctx, "get_menu", { restaurant_id: r.restaurant_id });
    const dishes = body.menu.filter((d) => d.orderable);
    if (dishes.length >= 2 && new Set(dishes.slice(0, 2).map((d) => d.name)).size === 2) out.push({ id: r.restaurant_id, name: r.name, dishes });
    if (out.length === 2) return out as [Place, Place];
  }
  throw new Error("not enough restaurants");
}
const panel = (page: Page) => page.getByRole("complementary", { name: "Your cart" });
const add = (page: Page, d: Dish) => page.getByRole("button", { name: `Add ${d.name} to cart`, exact: true }).first().click();
const badge = (page: Page, n: number) => expect(page.getByRole("button", { name: `Open cart, ${n} item${n === 1 ? "" : "s"}` })).toBeVisible();

test("sharing one restaurant never hides what you add at another", async ({ page, context }) => {
  await signUp(context, { diet: "nonveg", allergens: [], budget: 100000 });
  const [a, b] = await twoPlaces(context);
  await page.goto(`/r/${a.id}`);
  await page.getByRole("button", { name: "Order together" }).click();
  await expect(page).toHaveURL(/\/groups\/grp_/);
  await page.goto(`/r/${b.id}`);
  await add(page, b.dishes[0]!);
  await expect(panel(page).getByText("Your own cart · from")).toBeVisible();
  await expect(panel(page).getByRole("button", { name: `Increase ${b.dishes[0]!.name}` })).toBeVisible();
  await expect(panel(page).getByText("Shared cart · live")).toBeVisible();
  await badge(page, 1);
  await panel(page).getByRole("link", { name: "Review order" }).click(); // an empty share does not block your own order
  await expect(page.getByRole("button", { name: /^Place order/ })).toBeVisible();
});

test("while sharing, dishes added from the menu or by Genie's tools show in the shared cart and survive stopping", async ({ page, context }) => {
  await signUp(context, { diet: "nonveg", allergens: [], budget: 100000 });
  const [a] = await twoPlaces(context);
  const [first, second] = a.dishes as [Dish, Dish];
  await page.goto(`/r/${a.id}`);
  await add(page, first);
  await panel(page).getByRole("button", { name: "Generate invite link" }).click();
  await expect(panel(page).getByText("Shared cart · live")).toBeVisible();
  await add(page, first);
  await expect(panel(page).getByText(`2 × ${first.name}`)).toBeVisible();
  await tool(context, "add_to_cart", { dish_id: second.dish_id }); // the call Genie and MCP clients make
  await expect(panel(page).getByText(`1 × ${second.name}`)).toBeVisible({ timeout: 25_000 });
  await badge(page, 3);
  await panel(page).getByRole("button", { name: /Stop sharing/ }).click();
  await expect(panel(page).getByRole("button", { name: "Review order" })).toBeVisible();
  await badge(page, 3);
});

test("the menu shows what is in the cart and can take it back off, shared or not", async ({ page, context }) => {
  await signUp(context, { diet: "nonveg", allergens: [], budget: 100000 });
  const [a] = await twoPlaces(context);
  const d = a.dishes[0]!;
  const remove = () => page.getByRole("button", { name: `Remove one ${d.name}`, exact: true }).first().click();
  await page.goto(`/r/${a.id}`);
  await add(page, d);
  await expect(page.getByText("1 in cart").first()).toBeVisible();
  await add(page, d);
  await badge(page, 2);
  await remove();
  await badge(page, 1);
  await panel(page).getByRole("button", { name: "Generate invite link" }).click();
  await add(page, d);
  await expect(panel(page).getByText(`2 × ${d.name}`)).toBeVisible();
  await remove();
  await expect(panel(page).getByText(`1 × ${d.name}`)).toBeVisible();
  await remove();
  await expect(page.getByText("1 in cart")).toHaveCount(0);
});

test("a group menu with nothing for a friend says why instead of showing an empty list", async ({ page, context, browser }) => {
  await signUp(context, { diet: "nonveg", allergens: [], budget: 100000 });
  const [a] = await twoPlaces(context);
  await page.goto(`/r/${a.id}`);
  await page.getByRole("button", { name: "Order together" }).click();
  await expect(page).toHaveURL(/\/groups\/grp_/);
  const link = await page.getByRole("textbox", { name: /invite link/i }).inputValue();

  const other = await browser.newContext();
  await signUp(other, { diet: "jain", allergens: ["dairy", "tree_nut", "peanut", "gluten", "soy", "sesame"] });
  const friend = await other.newPage();
  await friend.goto(link);
  await friend.getByRole("button", { name: /Join/ }).click();
  await expect(friend.getByRole("heading", { name: "Pick your dishes" })).toBeVisible();
  const rows = friend.getByRole("region", { name: "Pick your dishes" }).getByRole("listitem");
  await expect(rows.first()).toBeVisible();
  const addable = await friend.getByRole("button", { name: /^More / }).count();
  expect(addable).toBeLessThan(await rows.count());
  if (addable === 0) await expect(friend.getByText("Nothing on this menu can be added for this group")).toBeVisible();
  await expect(rows.last()).toContainText(/Not |Contains|Closed|safe/i);
  await other.close();
});
