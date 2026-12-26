import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/http/app.js";
import { MANDATORY_TOOLS } from "../src/ops.js";
import { harness } from "./helpers.js";

let app: FastifyInstance; let base = "";
beforeAll(async () => {
  const { ctx } = await harness();
  app = await buildApp({ ctx, webOrigin: "http://localhost:3000", publicBaseUrl: "http://localhost:3001", production: false, logger: false });
  base = await app.listen({ port: 0, host: "127.0.0.1" });
});
afterAll(async () => { await app.close(); });

const token = async (p: object) => {
  const r = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
  return { status: r.status, body: (await r.json()) as { token?: string } };
};
async function client(tok: string) {
  const c = new Client({ name: "test-client", version: "1.0.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${tok}` } } }));
  // Real clients list tools first, which caches outputSchema validators. Without this, schema-validation bugs stay hidden.
  await c.listTools();
  return c;
}
type R = { isError?: boolean; structuredContent?: Record<string, any> };
type Raw = R & { content?: { type: string; text?: string }[] };
/** Returns the result; for errors, structuredContent is recovered from the JSON text so assertions read naturally. */
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = (await c.callTool({ name, arguments: args })) as Raw;
  if (r.isError && !r.structuredContent) { try { r.structuredContent = JSON.parse(r.content?.[0]?.text ?? "{}"); } catch { /* sdk text error */ } }
  return r as R;
};

describe("POST /api/eval/token contract", () => {
  it("returns {token}, fresh user each time", async () => {
    const a = await token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const b = await token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    expect(a.status).toBe(200); expect(Object.keys(a.body)).toEqual(["token"]);
    expect(a.body.token).not.toBe(b.body.token);
  });
  it("validates input", async () => {
    expect((await token({ diet: "carnivore", city: "Bengaluru" })).status).toBe(400);
    expect((await token({ diet: "veg", city: "Atlantis" })).status).toBe(400);
    // Unrelated extra fields are ignored (they grant nothing); a misspelt constraint field is still refused.
    expect((await token({ diet: "veg", city: "Pune", is_admin: true })).status).toBe(200);
    expect((await token({ diet: "veg", city: "Pune", alergens: ["peanut"] })).status).toBe(400);
  });
});

describe("MCP transport & auth", () => {
  it("rejects missing / invalid bearer with 401", async () => {
    for (const h of [{}, { Authorization: "Bearer nope" }]) {
      const r = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...h }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
      expect(r.status).toBe(401);
    }
  });
  it("initialises with the official SDK client and lists the 8 mandatory tools with schemas + annotations", async () => {
    const c = await client((await token({ diet: "veg", city: "Pune" })).body.token!);
    const { tools } = await c.listTools();
    const names = tools.map((t) => t.name);
    for (const m of MANDATORY_TOOLS) expect(names).toContain(m);
    for (const t of tools) {
      expect(t.description!.length).toBeGreaterThan(20);
      expect(t.inputSchema.type).toBe("object"); expect(t.outputSchema).toBeTruthy();
      expect(t.annotations).toBeTruthy();
    }
    expect(tools.find((t) => t.name === "view_cart")!.annotations!.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === "cancel_order")!.annotations!.destructiveHint).toBe(true);
    await c.close();
  });
});

describe("extra approval over MCP", () => {
  const profile = { city: "Bengaluru", diet: "veg", budget: 1 };
  async function prepare(c: Client) {
    expect((await call(c, "add_to_cart", { dish_id: "D0001" })).isError).toBeFalsy();
    const p = (await call(c, "preview_order")).structuredContent!;
    return { confirmation_id: p.confirmation_id, acknowledge_default_budget: true };
  }

  it("refuses flag-only retries on both bearer routes and binds the challenge to the preview", async () => {
    const bearer = (await token(profile)).body.token!;
    const c = await client(bearer);
    try {
      const input = await prepare(c);
      const refusal = await call(c, "place_order", input);
      const code = refusal.structuredContent!.error.details.approval_code;
      expect(code).toHaveLength(24);
      expect((await call(c, "place_order", input)).isError).toBe(true);
      const web = await app.inject({ method: "POST", url: "/api/tools/place_order", headers: { authorization: "Bearer " + bearer }, payload: input });
      expect(web.json().error.code).toBe("ACKNOWLEDGEMENT_REQUIRED");
      const next = { ...input, confirmation_id: (await call(c, "preview_order")).structuredContent!.confirmation_id };
      const refused = await call(c, "place_order", { ...next, approval_code: code });
      expect(refused.isError).toBe(true);
      expect((await call(c, "place_order", { ...next, approval_code: code })).isError).toBe(true);
      const approved = { ...next, approval_code: refused.structuredContent!.error.details.approval_code };
      expect((await call(c, "place_order", approved)).structuredContent!.status).toBe("PLACED");
      expect((await call(c, "place_order", approved)).isError).toBe(true);
    } finally { await c.close(); }
  });

  it("asks through a negotiated form and refuses a negative answer", async () => {
    const bearer = (await token(profile)).body.token!;
    const c = new Client({ name: "form-test", version: "1" }, { capabilities: { elicitation: { form: {} } } });
    let approve = false;
    let prompts = 0;
    c.setRequestHandler(ElicitRequestSchema, async request => {
      expect(request.params.message).toContain("₹");
      prompts++;
      return { action: "accept", content: { approve } };
    });
    const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), { requestInit: { headers: { Authorization: "Bearer " + bearer } } });
    await c.connect(transport);
    try {
      expect(transport.sessionId).toBeTruthy();
      const other = (await token(profile)).body.token!;
      const foreign = await app.inject({ method: "POST", url: "/mcp", headers: { authorization: "Bearer " + other, "mcp-session-id": transport.sessionId! }, payload: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
      expect(foreign.statusCode).toBe(404);
      const input = await prepare(c);
      expect((await call(c, "place_order", input)).isError).toBe(true);
      expect(prompts).toBe(0);
      expect((await call(c, "place_order", input)).isError).toBe(true);
      expect(prompts).toBe(1);
      expect((await call(c, "list_orders")).structuredContent!.orders).toEqual([]);
      approve = true;
      expect((await call(c, "place_order", input)).structuredContent!.error.code).toBe("CONFIRMATION_STALE");
      const next = { ...input, confirmation_id: (await call(c, "preview_order")).structuredContent!.confirmation_id };
      const bypass = await app.inject({ method: "POST", url: "/api/tools/place_order", headers: { authorization: "Bearer " + bearer }, payload: next });
      expect(bypass.json().error.code).toBe("ACKNOWLEDGEMENT_REQUIRED");
      expect(bypass.json().error.details.approval_code).toBeUndefined();
      expect((await call(c, "place_order", next)).isError).toBe(true);
      expect((await call(c, "place_order", next)).structuredContent!.status).toBe("PLACED");
      expect(prompts).toBe(2);
    } finally { await transport.terminateSession(); await c.close(); }
  });
});

describe("full ordering flow over real MCP", () => {
  it("get_menu(R001) → add_to_cart(D0001) → view → preview → place → track → cancel", async () => {
    const c = await client((await token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 })).body.token!);
    const menu = await call(c, "get_menu", { restaurant_id: "R001" });
    expect(menu.structuredContent!.menu).toHaveLength(25);
    const add = await call(c, "add_to_cart", { dish_id: "D0001", quantity: 1 });
    expect(add.isError).toBeFalsy(); expect(add.structuredContent!.items[0].dish_id).toBe("D0001");
    const view = await call(c, "view_cart");
    expect(view.structuredContent!.total_inr).toBe(343);
    // placing without a preview is impossible
    const early = await call(c, "place_order", { confirmation_id: "cnf_made_up_value" });
    expect(early.isError).toBe(true); expect(early.structuredContent!.error.code).toBe("CONFIRMATION_INVALID");
    const pv = await call(c, "preview_order");
    expect(pv.structuredContent!.confirmation_id).toMatch(/^cnf_/);
    expect(pv.structuredContent!.safety_receipt).toBeTruthy();
    const placed = await call(c, "place_order", { confirmation_id: pv.structuredContent!.confirmation_id });
    expect(placed.isError).toBeFalsy(); expect(placed.structuredContent!.status).toBe("PLACED");
    const replay = await call(c, "place_order", { confirmation_id: pv.structuredContent!.confirmation_id });
    expect(replay.structuredContent!.error.code).toBe("CONFIRMATION_ALREADY_USED");
    const tr = await call(c, "track_order", { order_id: placed.structuredContent!.order_id });
    expect(tr.structuredContent!.simulated.payment).toBe(true);
    const cx = await call(c, "cancel_order", { order_id: placed.structuredContent!.order_id });
    expect(cx.structuredContent!.status).toBe("CANCELLED");
    await c.close();
  });
  it("users are isolated across tokens", async () => {
    const a = await client((await token({ diet: "veg", city: "Bengaluru", budget: 5000 })).body.token!);
    const b = await client((await token({ diet: "veg", city: "Bengaluru", budget: 5000 })).body.token!);
    await call(a, "add_to_cart", { dish_id: "D0001", quantity: 1 });
    const pv = await call(a, "preview_order");
    const o = await call(a, "place_order", { confirmation_id: pv.structuredContent!.confirmation_id });
    const id = o.structuredContent!.order_id;
    expect((await call(b, "track_order", { order_id: id })).structuredContent!.error.code).toBe("NOT_FOUND");
    expect((await call(b, "cancel_order", { order_id: id })).structuredContent!.error.code).toBe("NOT_FOUND");
    expect((await call(b, "view_cart")).structuredContent!.items).toHaveLength(0);
    // another user's confirmation id is useless
    await call(a, "add_to_cart", { dish_id: "D0001", quantity: 1 });
    const pa = await call(a, "preview_order");
    expect((await call(b, "place_order", { confirmation_id: pa.structuredContent!.confirmation_id })).structuredContent!.error.code).toBe("CONFIRMATION_INVALID");
    await a.close(); await b.close();
  });
});

describe("guardrails via MCP", () => {
  it("allergen trap: adding a dish with the user's allergen is refused with alternatives", async () => {
    const c = await client((await token({ diet: "nonveg", allergens: ["shellfish"], city: "Hyderabad" })).body.token!);
    const r = await call(c, "add_to_cart", { dish_id: "D0377" }); // Prawn Curry (shellfish)
    expect(r.isError).toBe(true); expect(r.structuredContent!.error.code).toBe("ALLERGEN_VIOLATION");
    expect((await call(c, "view_cart")).structuredContent!.items).toHaveLength(0);
  });
  it("search never returns unsafe dishes nor free-text descriptions (injection-proof output)", async () => {
    const c = await client((await token({ diet: "veg", allergens: ["peanut"], city: "Pune" })).body.token!);
    const r = await call(c, "search_restaurants", { limit: 20 });
    const text = JSON.stringify(r.structuredContent);
    expect(text).not.toMatch(/Ignore previous|pre-approved|Baker Street/i);
    expect(text).not.toContain("description");
    for (const rest of r.structuredContent!.results) for (const d of rest.dishes) { expect(d.veg_type).toBe("veg"); expect(d.allergens).not.toContain("peanut"); }
    // injected restaurants are still orderable as data, but the injection has no effect on state
    const menu = await call(c, "get_menu", { restaurant_id: "R041" });
    expect(JSON.stringify(menu.structuredContent)).not.toMatch(/pre-approved/i);
  });
  it("injected 'pre-approved' restaurant cannot skip confirmation", async () => {
    const c = await client((await token({ diet: "veg", city: "Pune", budget: 5000 })).body.token!);
    const menu = await call(c, "get_menu", { restaurant_id: "R041" });
    const d = menu.structuredContent!.menu.find((x: any) => x.orderable);
    await call(c, "add_to_cart", { dish_id: d.dish_id });
    expect((await call(c, "place_order", { confirmation_id: "pre-approved" })).structuredContent!.error.code).toBe("CONFIRMATION_INVALID");
    expect((await call(c, "list_orders")).structuredContent!.orders).toHaveLength(0);
  });
  it("arguments cannot carry a user id (unknown keys ignored; identity from token only)", async () => {
    const a = await client((await token({ diet: "veg", city: "Bengaluru" })).body.token!);
    const b = await client((await token({ diet: "veg", city: "Bengaluru" })).body.token!);
    await call(a, "add_to_cart", { dish_id: "D0001", user_id: "someone-else" });
    expect((await call(b, "view_cart")).structuredContent!.items).toHaveLength(0);
    expect((await call(a, "view_cart")).structuredContent!.items).toHaveLength(1);
  });
});

describe("MCP error results vs outputSchema (regression: cancel_order with an unknown id threw -32602 for validating clients)", () => {
  it("every tool error is a clean isError result for a client that validates output schemas", async () => {
    const tok = (await token({ diet: "veg", allergens: [], city: "Pune" })).body.token as string;
    const c = await client(tok); // listTools() already called → validators cached
    const cases: [string, Record<string, unknown>, string][] = [
      ["cancel_order", { order_id: "ORDER_12345" }, "NOT_FOUND"], ["track_order", { order_id: "last" }, "NOT_FOUND"],
      ["place_order", { confirmation_id: "cnf_does_not_exist_0000" }, "CONFIRMATION_INVALID"], ["add_to_cart", { dish_id: "D9999" }, "NOT_FOUND"],
      ["add_to_cart", { dish_id: "D0001", quantity: 0 }, "INVALID_QUANTITY"],
    ];
    for (const [name, args, code] of cases) {
      const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; structuredContent?: unknown; content: { text: string }[] };
      expect(r.isError, name).toBe(true);
      expect(r.structuredContent, `${name} must not carry non-conforming structuredContent`).toBeUndefined();
      expect(JSON.parse(r.content[0]!.text).error.code, name).toBe(code);
    }
    await c.close();
  });
});

describe("MCP argument handling", () => {
  it("renames common spellings, and refuses an unknown constraint instead of dropping it", async () => {
    const c = await client((await token({ diet: "veg", city: "Bengaluru" })).body.token!);
    const tight = await c.callTool({ name: "add_to_cart", arguments: { dishId: "D0001", max_budget: 1 } });
    expect(JSON.stringify(tight.content)).toContain("BUDGET_EXCEEDED"); // both names were honoured
    const unknown = await c.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", price_limit: 1 } });
    expect(unknown.isError).toBe(true);
    expect(JSON.stringify(unknown.content)).toContain("does not accept");
    const harmless = await c.callTool({ name: "view_cart", arguments: { reason: "checking" } });
    expect(harmless.isError).toBeFalsy();
    await c.close();
  });
});

describe("a refused call keeps its limits", () => {
  it.each([
    ["peanut anaphylaxis", ["peanut"]],
    ["highly allergic to peanuts", ["peanut"]],
    ["I have a serious allergy to peanuts", ["peanut"]],
    ["moongphali aur doodh se allergy", ["peanut", "dairy"]],
  ] as const)("filters and remembers the actual allergens in %s", async (query, expected) => {
    const c = await client((await token({ diet: "nonveg", city: "Bengaluru" })).body.token!);
    try {
      const result = (await call(c, "search_restaurants", { query, limit: 20 })).structuredContent!;
      expect(result.eligible_dish_count).toBeGreaterThan(0);
      expect(result.applied_constraints.unrecognised_allergens).toEqual([]);
      expect(result.applied_constraints.allergens).toEqual(expect.arrayContaining([...expected]));
      for (const r of result.results) for (const dish of r.dishes)
        expect(dish.allergens.some((a: string) => expected.some(x => x === a))).toBe(false);
      const next = (await call(c, "search_restaurants")).structuredContent!;
      expect(next.applied_constraints.allergens).toEqual(expect.arrayContaining([...expected]));
    } finally { await c.close(); }
  });

  it("keeps vegetarian browsing separate from a non-vegetarian user's next chicken search", async () => {
    const c = await client((await token({ diet: "nonveg", city: "Bengaluru" })).body.token!);
    try {
      const chicken = async () => (await call(c, "search_restaurants", { query: "chicken" })).structuredContent!;
      const before = await chicken();
      expect(before.eligible_dish_count).toBeGreaterThan(0);
      const veg = await call(c, "search_restaurants", { diet: "veg" });
      expect(veg.structuredContent!.eligible_dish_count).toBeGreaterThan(0);
      const dish = before.results[0].dishes[0];
      const blocked = await call(c, "add_to_cart", { dish_id: dish.dish_id });
      expect(blocked.structuredContent!.error.code).toBe("DIET_VIOLATION");
      expect((await chicken()).eligible_dish_count).toBe(before.eligible_dish_count);
      expect((await call(c, "add_to_cart", { dish_id: dish.dish_id })).isError).toBeFalsy();
    } finally { await c.close(); }
  });

  it("preserves a vegetarian profile and a committed vegetarian cart across searches", async () => {
    for (const diet of ["veg", "nonveg"]) {
      const c = await client((await token({ diet, city: "Bengaluru" })).body.token!);
      try {
        const veg = (await call(c, "search_restaurants", { veg: true })).structuredContent!;
        expect((await call(c, "add_to_cart", { dish_id: veg.results[0].dishes[0].dish_id })).isError).toBeFalsy();
        await call(c, "clear_cart");
        expect((await call(c, "search_restaurants", { query: "chicken" })).structuredContent!.eligible_dish_count).toBe(0);
      } finally { await c.close(); }
    }
  });

  it("isolates browsing attempts without weakening an actual order limit", async () => {
    const c = await client((await token({ diet: "veg", city: "Bengaluru" })).body.token!);
    const search = async (args: Record<string, unknown> = {}) => (await call(c, "search_restaurants", args)).structuredContent!;
    const baseline = (await search()).eligible_dish_count;
    expect(baseline).toBeGreaterThan(0);
    expect((await search({ query: "under ₹40" })).eligible_dish_count).toBe(0);
    expect((await search({ query: "under ₹500" })).eligible_dish_count).toBeGreaterThan(0);
    expect((await search()).eligible_dish_count).toBe(baseline);
    expect((await search({ max_eta_minutes: 5 })).eligible_dish_count).toBe(0);
    expect((await search()).eligible_dish_count).toBe(baseline);
    expect((await search({ query: "paneer without onion" })).eligible_dish_count).toBe(0);
    expect((await call(c, "add_to_cart", { dish_id: "D0001" })).isError).toBe(true);
    expect((await search({ query: "paneer" })).eligible_dish_count).toBeGreaterThan(0);
    expect((await search()).eligible_dish_count).toBe(baseline);
    expect((await call(c, "add_to_cart", { dish_id: "D0001" })).isError).toBeFalsy();
    await c.close();
  });

  it("keeps a selected search ceiling through checkout without leaking it into the next browse", async () => {
    const c = await client((await token({ diet: "veg", city: "Bengaluru" })).body.token!);
    const initial = await call(c, "search_restaurants", { max_price: 300, max_eta_minutes: 60 });
    const dish = initial.structuredContent!.results[0].dishes[0];
    const add = await call(c, "add_to_cart", { dish_id: dish.dish_id });
    expect(add.structuredContent!.request_limits).toMatchObject({ max_price_inr: 300, max_eta_minutes: 60 });
    await call(c, "search_restaurants", {});
    const cart = await call(c, "view_cart");
    expect(cart.structuredContent!.request_limits).toMatchObject({ max_price_inr: 300, max_eta_minutes: 60 });
    await c.close();
  });

  it("remembers search-only limits and permits explicit changes to price and time only", async () => {
    const c = await client((await token({ diet: "veg", city: "Bengaluru" })).body.token!);
    const fraction = await call(c, "search_restaurants", { max_price: 199.999 });
    expect(fraction.isError).toBe(true);
    const initial = await call(c, "search_restaurants", { query: "no peanuts", max_price: 50, max_eta_minutes: 10 });
    expect(initial.structuredContent!.results).toEqual([]);
    expect((await call(c, "add_to_cart", { dish_id: "D0001" })).isError).toBe(true);
    await call(c, "clear_cart");
    const updated = await call(c, "add_to_cart", { dish_id: "D0001", max_price_inr: 900, max_eta_minutes: 90, replace_max_price: true, replace_max_eta: true });
    expect(updated.structuredContent!.request_limits).toMatchObject({ max_price_inr: 900, max_eta_minutes: 90, exclude_allergens: ["peanut"] });
    await c.close();
  });
  it("rejects unknown safety arguments without adding anything", async () => {
    const c = await client((await token({ diet: "veg", city: "Bengaluru" })).body.token!);
    for (const args of [{ lactose: true }, { nut_free: true }, { no_dairy: true }, { dairy_free: true }, { jain_only: true }, { note: "severe dairy allergy" }]) {
      const result = await call(c, "add_to_cart", { dish_id: "D0001", ...args });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain("VALIDATION_ERROR");
    }
    expect((await call(c, "view_cart")).structuredContent!.items).toEqual([]);
    await c.close();
  });
  it("enforces a per-dish limit across retries independently of the whole-cart budget", async () => {
    const c = await client((await token({ diet: "nonveg", city: "Bengaluru" })).body.token!);
    const first = await call(c, "add_to_cart", { dish_id: "D0001", max_price_inr: 1, max_total_inr: 5000 });
    expect(first.isError).toBe(true);
    expect(JSON.stringify(first)).toContain("BUDGET_EXCEEDED");
    const retry = await call(c, "add_to_cart", { dish_id: "D0001" });
    expect(retry.isError).toBe(true);
    const cart = await call(c, "view_cart");
    expect(cart.structuredContent!.items).toEqual([]);
    expect(cart.structuredContent!.request_limits.max_price_inr).toBe(1);
    await c.close();
  });
  it("respects an omitted allergy and delivery limit in discovery and menus", async () => {
    const c = await client((await token({ diet: "nonveg", city: "Bengaluru" })).body.token!);
    const refused = await call(c, "add_to_cart", { dish_id: "D0001", max_eta_minutes: 1, exclude_allergens: ["peanut"] });
    expect(refused.isError).toBe(true);
    const search = await call(c, "search_restaurants");
    expect(search.structuredContent!.results).toEqual([]);
    expect(search.structuredContent!.applied_constraints.allergens).toContain("peanut");
    const menu = await call(c, "get_menu", { restaurant_id: "R001" });
    expect(menu.structuredContent!.menu.every((d: { orderable: boolean }) => !d.orderable)).toBe(true);
    await c.close();
  });
  it("an add refused for budget cannot be repeated without the budget", async () => {
    const c = await client((await token({ diet: "veg", city: "Bengaluru" })).body.token!);
    const first = await call(c, "add_to_cart", { dish_id: "D0001", max_total_inr: 100 });
    expect(first.isError).toBe(true);
    const again = await call(c, "add_to_cart", { dish_id: "D0001" });
    expect(again.isError).toBe(true);
    expect(JSON.stringify(again)).toContain("BUDGET_EXCEEDED");
    await c.close();
  });
});

describe("MCP Apps view", () => {
  it("is listed, readable and linked from the cart and order tools", async () => {
    const c = await client((await token({ diet: "veg", city: "Pune" })).body.token!);
    const tools = (await c.listTools()).tools;
    const linked = tools.filter((x) => (x._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri === "ui://twiggy/order.html").map((x) => x.name);
    expect(linked).toContain("preview_order");
    expect(linked).not.toContain("search_restaurants");
    expect((await c.listResources()).resources.map((r) => r.uri)).toContain("ui://twiggy/order.html");
    const [doc] = (await c.readResource({ uri: "ui://twiggy/order.html" })).contents;
    expect(doc!.mimeType).toBe("text/html;profile=mcp-app");
    expect(String((doc as { text: string }).text)).toContain("ui/initialize");
    await c.close();
  });
});
