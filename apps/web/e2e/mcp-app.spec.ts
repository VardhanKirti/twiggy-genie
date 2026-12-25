import { WIDGET_HTML } from "../../api/src/mcp/widget";
import { expect, expectNoSeriousA11y, test } from "./fixtures";

/** A stand-in MCP Apps host: answers the handshake, then sends a tool result, as the specification describes. */
async function host(page: import("@playwright/test").Page, structuredContent: object) {
  // A real http page: Chrome crashes on a sandboxed frame inside about:blank.
  await page.route("**/__mcp_host", (r) => r.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="en"><head><title>host</title></head><body><iframe title="view" sandbox="allow-scripts" style="width:420px;height:600px;border:0"></iframe></body></html>` }));
  await page.goto("/__mcp_host");
  await page.evaluate(([html, result]) => {
    const frame = document.querySelector("iframe")!;
    (window as unknown as { log: string[] }).log = [];
    window.addEventListener("message", (e) => {
      const m = e.data;
      (window as unknown as { log: string[] }).log.push(m.method);
      if (m.method === "ui/initialize") frame.contentWindow!.postMessage({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2026-01-26", hostContext: { theme: "light" } } }, "*");
      if (m.method === "ui/notifications/initialized") frame.contentWindow!.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: JSON.parse(result!) } }, "*");
    });
    frame.srcdoc = html!;
  }, [WIDGET_HTML, JSON.stringify(structuredContent)]);
  return page.frameLocator("iframe");
}

test("the in-assistant view draws the receipt, treats catalogue text as text and never calls a tool", async ({ page }) => {
  const view = await host(page, {
    confirmation_id: "cnf_x", restaurant: { name: "<img src=x onerror=alert(1)>" },
    items: [{ name: "Veg Thali", quantity: 2, line_total_inr: 500 }], total_inr: 500, requires_acknowledgement: [],
    safety_receipt: { diet: { required: "veg" }, allergens: { avoiding: ["tree_nut"] }, budget: { request_cap_inr: 600 }, disclaimer: "Metadata only." },
  });
  await expect(view.getByRole("heading", { name: /Check your order/ })).toContainText("<img src=x");
  await expect(view.locator("img")).toHaveCount(0);
  await expect(view.getByText("2 × Veg Thali")).toBeVisible();
  await expect(view.getByText("Allergens avoided: tree nut")).toBeVisible();
  await expect(view.getByText("Within your budget of ₹600")).toBeVisible();
  await expect(view.getByText(/Nothing is ordered yet/)).toBeVisible();
  const log = await page.evaluate(() => (window as unknown as { log: string[] }).log);
  expect(log).toContain("ui/notifications/size-changed");
  expect(log.filter((m) => m === "tools/call")).toEqual([]);
});

test("the in-assistant view draws a cart and a placed order", async ({ page }) => {
  const items = [{ name: "Masala Dosa", quantity: 1, line_total_inr: 120, unit_price_inr: 120 }];
  const cart = await host(page, { restaurant: { name: "Dosa House" }, items, total_inr: 120, issues: [], eta: { minutes: 25 } });
  await expect(cart.getByRole("heading", { name: "Your cart · Dosa House" })).toBeVisible();
  await expect(cart.getByText("About 25 minutes (simulated).")).toBeVisible();
  const order = await host(page, { order_id: "o1", status: "OUT_FOR_DELIVERY", restaurant: { name: "Dosa House" }, items, total_inr: 120, minutes_remaining: 7 });
  await expect(order.getByRole("heading", { name: "Order out for delivery · Dosa House" })).toBeVisible();
});
