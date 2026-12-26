import { expect, expectNoSeriousA11y, signUp, test, tool } from "./fixtures";
import type { Page } from "@playwright/test";

/**
 * The scripted UI tests use an event stream that has the exact shape
 * of apps/api/src/agent/genie.ts (GenieEvent). That proves rendering, approval gating, stream-failure handling and a11y; the agent's
 * behaviour itself is covered by the API eval harness, not here.
 */
const sse = (events: object[]) => events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const receipt = { diet: { required: "veg", pass: true }, allergens: { avoiding: ["peanut"], unrecognised: [], pass: true }, restaurant_open: { pass: true }, price_verified: { pass: true, source: "catalogue" }, budget: { request_cap_inr: 300, default_budget_inr: 500, pass: true, default_budget_exceeded: false }, disclaimer: "Dataset-based check, not a real-world food-safety guarantee." };
const dish = { dish_id: "D0001", name: "Test Paneer Tikka", price_inr: 240, veg_type: "veg", jain_friendly: false, spice_level: 3, allergens: [], prep_minutes: 15, rating: 4.4, eta_minutes: 28 };
const item = { dish_id: "D0001", name: "Test Paneer Tikka", quantity: 1, unit_price_inr: 240, line_total_inr: 240, veg_type: "veg", spice_level: 3, allergens: [] };
const order = { order_id: "ord_test123456", status: "PLACED", restaurant: { restaurant_id: "R005", name: "Test Kitchen" }, items: [], total_inr: 240, delivery: { address: "x", city: "Bengaluru" }, placed_at: new Date().toISOString(), eta_minutes: 28, minutes_remaining: 28, cancellable: true, timeline: [], simulated: { delivery: true, payment: true, note: "Simulated." } };

const turn1 = sse([
  { type: "start", conversation_id: "conv_test1", turn_id: "t1" },
  { type: "route", route: "order", constraints: { diet: "veg", extraAllergens: ["peanut"], maxPriceInr: 300, maxEtaMinutes: 30, minSpice: 3 } },
  { type: "tool", name: "search_restaurants", status: "start", args: { max_price_inr: 300 } },
  { type: "tool", name: "search_restaurants", status: "ok", ms: 41, summary: "1 matching dish" },
  { type: "tool", name: "preview_order", status: "error", ms: 9, code: "CART_EMPTY", summary: "Cart is empty." },
  { type: "text", delta: "Test Paneer Tikka fits: " }, { type: "text", delta: "veg, peanut-free, ₹240, about 28 minutes." },
  { type: "candidates", results: { city: "Bengaluru", applied_constraints: { diet: "veg", allergens: ["peanut"], unrecognised_allergens: [] }, eligible_dish_count: 1, filtered_out: {}, results: [{ restaurant_id: "R005", name: "Test Kitchen", cuisine: "North Indian", rating: 4.4, price_band: 2, is_open: true, distance_km: 2.1, dishes: [dish] }] } },
  { type: "preview", preview: { restaurant: { restaurant_id: "R005", name: "Test Kitchen" }, expires_at: new Date(Date.now() + 300_000).toISOString(), expires_in_seconds: 300, cart_version: 2, items: [item], total_inr: 240, eta: { minutes: 28, prepMinutes: 15, travelMinutes: 13, distanceKm: 2.1, simulated: true }, delivery: { address: "Test address", city: "Bengaluru" }, safety_receipt: receipt, requires_acknowledgement: [], simulated: { delivery: true, payment: true, note: "Delivery and payment are simulated." } } },
  { type: "done", turn_id: "t1", route: "order", latency_ms: 900, first_token_ms: 300, tools: ["search_restaurants"], text: "x" },
]);
const turn2 = sse([
  { type: "start", conversation_id: "conv_test1", turn_id: "t2" }, { type: "route", route: "checkout", constraints: {} },
  { type: "tool", name: "place_order", status: "ok", ms: 55, summary: "Order placed" },
  { type: "text", delta: "Done: your simulated order is placed." }, { type: "order", order },
  { type: "done", turn_id: "t2", route: "checkout", latency_ms: 400, first_token_ms: 100, tools: ["place_order"], text: "x" },
]);

async function mockGenie(page: Page, bodies: string[]) {
  const seen: { body: Record<string, unknown>; csrf: string | undefined }[] = [];
  await page.route("**/api/genie/chat", async (route) => {
    const req = route.request(); seen.push({ body: req.postDataJSON(), csrf: req.headers()["x-twiggy-csrf"] });
    await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" }, body: bodies[Math.min(seen.length - 1, bodies.length - 1)]! });
  });
  return seen;
}

test.describe("Genie chat UI (scripted stream)", () => {
  test("logged-out visitors are asked to log in", async ({ page }) => {
    await page.goto("/genie");
    await expect(page.getByRole("heading", { name: "Meet Genie" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Log in to chat" })).toBeVisible();
  });

  test("renders understood constraints, tool timeline, verified cards; approval is only via the button and sends the action", async ({ page, context }) => {
    await signUp(context, { diet: "veg", allergens: ["peanut"], budget: 1000 });
    const seen = await mockGenie(page, [turn1, turn2]);
    await page.goto("/genie");
    await expect(page.getByText("Try asking:")).toBeVisible();
    await expectNoSeriousA11y(page, "genie empty");
    await page.getByLabel("Message Genie").fill("something spicy under 300, 30 min, no peanuts");
    await page.getByRole("button", { name: "Send message" }).click();

    const reply = page.getByRole("article", { name: "Genie's reply" });
    await expect(reply.getByText("Understood:")).toBeVisible();
    await expect(reply.getByText("no peanut")).toBeVisible();
    await expect(reply.getByText("each under ₹300")).toBeVisible();
    await expect(reply.getByText("within 30 min")).toBeVisible();
    await expect(reply.getByText(/veg, peanut-free, ₹240/)).toBeVisible();
    await expect(reply.getByRole("region", { name: "Options Genie found" })).toContainText("Test Paneer Tikka");
    await reply.getByText(/What Genie did/).click();
    await expect(reply.getByText("Searched the menu")).toBeVisible();
    await expect(reply.getByText("41 ms")).toBeVisible();
    await expect(reply.getByText("CART_EMPTY")).toBeVisible(); // a refused tool step is shown honestly, not hidden
    const prev = reply.getByRole("region", { name: "Order summary awaiting your approval" });
    await expect(prev.getByText("₹240").first()).toBeVisible();
    await expect(prev.getByText("simulated").first()).toBeVisible();
    await expect(page.getByRole("timer", { name: "Time left to approve" })).toBeVisible();
    await expectNoSeriousA11y(page, "genie with cards");

    expect(seen).toHaveLength(1);
    expect(seen[0]!.csrf).toBe("1");
    expect(seen[0]!.body).toEqual({ message: "something spicy under 300, 30 min, no peanuts" }); // no user_id, no client-supplied identity

    await prev.getByRole("button", { name: /Approve/ }).click();
    await expect(page.getByRole("region", { name: "Order placed" })).toContainText("Order placed (simulated)");
    await expect(page.getByRole("link", { name: "Track this order" })).toHaveAttribute("href", "/orders/ord_test123456");
    expect(seen[1]!.body).toEqual({ conversation_id: "conv_test1", action: "approve", review_turn_id: "t1" });
    await expect(page.getByRole("button", { name: /Approve/ })).toHaveCount(0); // stale preview can no longer be approved
  });

  test("a stream that dies mid-answer shows an honest error and keeps the page usable", async ({ page, context }) => {
    await signUp(context, { diet: "nonveg", allergens: [] });
    await mockGenie(page, [sse([{ type: "start", conversation_id: "conv_x", turn_id: "t" }, { type: "text", delta: "Looking" }])]); // no done/error frame
    await page.goto("/genie");
    await page.getByLabel("Message Genie").fill("hello");
    await page.keyboard.press("Enter");
    await expect(page.locator("[role=alert]", { hasText: "ended early" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled(); // empty box, but not stuck in "busy"
    await page.getByLabel("Message Genie").fill("again");
    await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  });

  test("model-unavailable errors tell the user to check cart and orders; untrusted text is rendered as plain text", async ({ page, context }) => {
    await signUp(context, { diet: "nonveg", allergens: [] });
    await mockGenie(page, [sse([{ type: "start", conversation_id: "conv_y", turn_id: "t" }, { type: "text", delta: "<img src=x onerror=window.__pwned=1><b>bold</b>" }, { type: "error", code: "LLM_UNAVAILABLE", message: "x" }])]);
    await page.goto("/genie");
    await page.getByRole("button", { name: /Where is my order/ }).click();
    await expect(page.locator("[role=alert]", { hasText: "Check your cart and order history before retrying" })).toBeVisible();
    await expect(page.getByText("<img src=x onerror=window.__pwned=1><b>bold</b>")).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    expect(await page.locator("article b").count()).toBe(0);
  });

  test("substitution offer: Yes/No buttons send the consent message; nothing is added by the offer itself; old offers close", async ({ page, context }) => {
    await signUp(context, { diet: "veg", allergens: ["egg"], budget: 1000 });
    const offerTurn = sse([
      { type: "start", conversation_id: "conv_o", turn_id: "t1" }, { type: "route", route: "order", constraints: {} },
      { type: "tool", name: "search_restaurants", status: "ok", ms: 30, summary: "3 eligible dishes" },
      { type: "text", delta: "I couldn't find \"egg fried rice\" that fits your profile and constraints. The closest safe option is Test Fried Rice. I haven't added anything. Want me to add it? Reply \"yes\" or \"no\"." },
      { type: "offer", dish_id: "D0001", name: "Test Fried Rice", restaurant: "Test Kitchen", price_inr: 184, quantity: 1, requested: "egg fried rice" },
      { type: "done", turn_id: "t1", route: "order", latency_ms: 5, first_token_ms: 2, tools: [], text: "x" },
    ]);
    const answerTurn = sse([{ type: "start", conversation_id: "conv_o", turn_id: "t2" }, { type: "text", delta: "Added." }, { type: "done", turn_id: "t2", route: "order", latency_ms: 5, first_token_ms: 2, tools: [], text: "x" }]);
    const seen = await mockGenie(page, [offerTurn, answerTurn, offerTurn, answerTurn, offerTurn, answerTurn]);
    await page.goto("/genie");
    await page.getByLabel("Message Genie").fill("egg fried rice please"); await page.keyboard.press("Enter");

    const card = page.getByRole("region", { name: "Substitute offer awaiting your answer" });
    await expect(card).toContainText('Instead of "egg fried rice"');
    await expect(card).toContainText("Test Fried Rice");
    await expect(card).toContainText("₹184");
    await expect(card).toContainText("Nothing has been added to your cart");
    await expectNoSeriousA11y(page, "offer card");
    expect(await page.getByRole("button", { name: /^Open cart, 0/ }).count()).toBeGreaterThan(0); // the offer itself added nothing
    expect(seen).toHaveLength(1);

    await card.getByRole("button", { name: "Yes, add it" }).click();
    await expect(page.getByText("Added.")).toBeVisible();
    expect(seen[1]!.body).toEqual({ conversation_id: "conv_o", message: "yes" });
    await expect(card).toContainText("no longer open"); // a stale offer cannot be answered again
    await expect(page.getByRole("button", { name: "Yes, add it" })).toHaveCount(0);

    // a fresh offer, answered "No thanks"
    await page.getByLabel("Message Genie").fill("egg fried rice again"); await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "No thanks" }).click();
    expect(seen[3]!.body).toEqual({ conversation_id: "conv_o", message: "no" });

    // typing a different message instead closes the open offer (no hidden consent)
    await page.getByLabel("Message Genie").fill("egg fried rice once more"); await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Yes, add it" })).toBeVisible();
    await page.getByLabel("Message Genie").fill("actually show me desserts"); await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Yes, add it" })).toHaveCount(0);
  });

  test("mobile: input stays reachable, no horizontal scroll", async ({ page, context }) => {
    await signUp(context, { diet: "nonveg", allergens: [] });
    await mockGenie(page, [turn1]);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/genie");
    await page.getByLabel("Message Genie").fill("spicy");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: "Order summary awaiting your approval" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByLabel("Message Genie")).toBeInViewport();
  });
});

/** Stand-in for the browser's speech engines, so the test controls what is "heard" and records what is spoken. */
async function fakeSpeech(page: Page, heard: (string | string[])[], voices: string[] = []) {
  await page.addInitScript(({ lines, voices }) => {
    const w = window as unknown as Record<string, unknown>;
    let n = 0; w.__spoken = []; w.__langs = []; w.__readLangs = [];
    w.SpeechRecognition = w.webkitSpeechRecognition = class {
      lang = ""; onresult: ((e: unknown) => void) | null = null; onend: (() => void) | null = null;
      continuous = false;
      start() {
        (w.__langs as string[]).push(this.lang);
        const line = lines[n++] ?? "";
        const parts = Array.isArray(line) ? line : [line];
        const results: unknown[] = [];
        parts.forEach((transcript, index) => setTimeout(() => {
          results.push(Object.assign([{ transcript }], { isFinal: true }));
          this.onresult?.({ results });
          if (index === parts.length - 1 || !this.continuous) this.onend?.();
        }, 100 + index * 350));
      }
      stop() {} abort() {}
    };
    Object.defineProperty(window, "speechSynthesis", { value: {
      cancel() {}, getVoices: () => voices.map(lang => ({ lang })),
      speak: (u: { text: string; lang: string; onend?: () => void }) => {
        (w.__spoken as string[]).push(u.text);
        (w.__readLangs as string[]).push(u.lang);
        queueMicrotask(() => u.onend?.());
      },
    } });
    w.SpeechSynthesisUtterance = class { lang = ""; voice = null; constructor(public text: string) {} };
  }, { lines: heard, voices });
}

test.describe("Genie voice ordering", () => {
  for (const voices of [["en-US", "hi_IN"], ["en-US"]]) {
    test(`keeps both phrases and reads mixed script with ${voices.join(", ")}`, async ({ page, context }) => {
      await signUp(context);
      const phrases = ["It's a lovely day and", "mera kuch chatpata khane ka mnn ho rha h"];
      await fakeSpeech(page, [phrases], voices);
      const seen = await mockGenie(page, [sse([
        { type: "start", conversation_id: "conv_voice", turn_id: "t1" },
        { type: "text", delta: "Try this. आपको क्या पसंद है?" },
        { type: "done", turn_id: "t1", route: "clarify", latency_ms: 10, tools: [], text: "x" },
      ])]);
      await page.goto("/genie");
      await page.getByRole("button", { name: "Speak your order" }).click();
      await expect.poll(() => seen.length).toBe(1);
      expect(seen[0]!.body.message).toBe(phrases.join(" "));
      const spoken = () => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken);
      await expect.poll(spoken).toHaveLength(2);
      const parts = await spoken();
      expect(parts[0]).toContain("Try this");
      expect(parts[1]).toMatch(voices.length === 2 ? /आपको/ : /aapko/i);
      expect(await page.evaluate(() => (window as unknown as { __readLangs: string[] }).__readLangs)).toEqual(["en-US", voices.at(-1)]);
    });
  }
  test("real Genie and MCP: speak, adjust, approve twice and track the order in chat", async ({ page, context }) => {
    await signUp(context, { diet: "veg", allergens: ["peanut"], budget: 1 });
    await fakeSpeech(page, ["kuch teekha mangao 1500 ke andar bina moongphali"]);
    await page.goto("/genie");
    await page.getByRole("button", { name: "Speak your order" }).click();
    const summary = page.getByRole("region", { name: "Order summary awaiting your approval" }).last();
    await expect(summary).toBeVisible();
    await expect(summary).toContainText("peanut");
    await expect.poll(() => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken.length)).toBe(1);
    const before = await tool<{ items: { quantity: number; allergens: string[]; spice_level: number }[]; total_inr: number }>(context, "view_cart");
    expect(before.body.items[0]!.allergens).not.toContain("peanut");
    expect(before.body.items[0]!.spice_level).toBeGreaterThanOrEqual(3);
    expect(before.body.total_inr).toBeLessThanOrEqual(750);
    await page.getByLabel("Message Genie").fill("make it two");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(summary).toContainText("2 ×");
    await summary.getByRole("button", { name: /Approve/ }).click();
    const confirm = page.getByRole("button", { name: /Confirm ₹.* and place order/ });
    await expect(confirm).toBeVisible();
    expect((await tool<{ orders: unknown[] }>(context, "list_orders")).body.orders).toEqual([]);
    await confirm.click();
    const order = page.getByRole("region", { name: "Order placed" });
    await expect(order).toBeVisible();
    await expect(order).toContainText("delivered", { timeout: 60_000 });
    expect((await tool<{ orders: unknown[] }>(context, "list_orders")).body.orders).toHaveLength(1);
  });
  test("speaks the order in Hinglish, hears the summary and approves by voice against that turn", async ({ page, context }) => {
    await signUp(context, { diet: "veg", allergens: ["peanut"], budget: 1000 });
    await fakeSpeech(page, ["kuch teekha mangao 300 ke andar", "haan"]);
    const seen = await mockGenie(page, [turn1, turn2]);
    await page.goto("/genie");
    await page.getByRole("button", { name: "Speak your order" }).click();
    await expect(page.getByRole("region", { name: "Order summary awaiting your approval" })).toBeVisible();
    expect(seen[0]!.body).toEqual({ message: "kuch teekha mangao 300 ke andar" });
    const spoken = () => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken);
    await expect.poll(spoken).toEqual([expect.stringContaining("1 Test Paneer Tikka, from Test Kitchen. Total 240 rupees. Review the summary")]);
    await expectNoSeriousA11y(page, "genie voice");
    await page.getByLabel("Speak in").selectOption("hi-IN");
    await page.getByRole("button", { name: "Speak your order" }).click();
    await expect(page.getByRole("region", { name: "Order placed" })).toBeVisible();
    expect(seen[1]!.body).toEqual({ conversation_id: "conv_test1", message: "haan", review_turn_id: "t1" });
    expect(await page.evaluate(() => (window as unknown as { __langs: string[] }).__langs)).toEqual(["hi-IN", "hi-IN"]);
  });
});
