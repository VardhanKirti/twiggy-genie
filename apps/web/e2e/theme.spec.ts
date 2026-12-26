import { addFirstDish, expect, expectNoSeriousA11y, openFirstRestaurant, signUp, test } from "./fixtures";

test("dark mode and palettes: the choice survives a reload and every theme keeps readable contrast", async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await page.goto("/");
  const root = page.locator("html");
  const toggle = page.getByRole("switch", { name: "Dark mode" });
  await expect(root).toHaveAttribute("data-theme", "light");
  await expectNoSeriousA11y(page, "guest home, light");
  await toggle.click();
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expectNoSeriousA11y(page, "guest home, dark");
  await page.reload();
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(toggle).toHaveAttribute("aria-checked", "true");

  await signUp(context);
  await openFirstRestaurant(page);
  await addFirstDish(page);
  await page.screenshot({ path: "test-results/theme/menu-dark.png" });
  for (const palette of ["Garden", "Mango", "Berry", "Ocean"]) {
    await page.getByRole("button", { name: "Choose colours" }).click();
    await page.getByRole("button", { name: palette }).click();
    await expect(root).toHaveAttribute("data-palette", palette.toLowerCase());
    for (const theme of ["dark", "light"]) {
      if ((await root.getAttribute("data-theme")) !== theme) await toggle.click();
      await expectNoSeriousA11y(page, `menu, ${palette} ${theme}`);
      await page.goto("/");
      await expect(page.locator('a[href^="/r/"]').first()).toBeVisible();
      await expectNoSeriousA11y(page, `home, ${palette} ${theme}`);
      await page.screenshot({ path: `test-results/theme/home-${palette.toLowerCase()}-${theme}.png` });
      await page.goBack();
      await expect(page.getByRole("heading", { level: 2, name: /^Menu/ })).toBeVisible();
    }
  }
});
