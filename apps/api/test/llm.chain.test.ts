import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { z } from "zod";
import { describe, expect, it } from "vitest";
import {
  AiSdkLlm, LlmUnavailableError, allowNullForOptional, estimateTokens, isProviderLimit, isToolArgError, llmConfigFromEnv, parseChain, parseDurationMs,
  retryAfterMs, stripNulls, type LlmConfig, type ModelConfig,
} from "../src/agent/llm.js";
import { QuotaGuard } from "../src/agent/quota.js";
import { cleanRequestedItem, waitPhrase, withNextStep } from "../src/agent/genie.js";

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const clock = (t0 = 1_000_000_000_000) => { const c = { t: t0 }; return { c, now: () => c.t }; };

describe("QuotaGuard", () => {
  it("enforces a rolling daily cap and reports when capacity returns", () => {
    const k = clock(); const g = new QuotaGuard({ m: { rpd: 3 } }, { now: k.now });
    for (let i = 0; i < 3; i++) { expect(g.check("m", 10).ok).toBe(true); g.record("m", 10); k.c.t += 1000; }
    const v = g.check("m", 10);
    expect(v).toMatchObject({ ok: false, reason: "rpd" });
    k.c.t += DAY; // the oldest request has aged out of the rolling window
    expect(g.check("m", 10).ok).toBe(true);
  });
  it("applies per-minute and per-hour caps independently", () => {
    const k = clock(); const g = new QuotaGuard({ m: { rpm: 2, rph: 5 } }, { now: k.now });
    g.record("m", 1); g.record("m", 1);
    expect(g.check("m", 1)).toMatchObject({ ok: false, reason: "rpm" });
    k.c.t += MIN + 1; expect(g.check("m", 1).ok).toBe(true);
    g.record("m", 1); g.record("m", 1); g.record("m", 1); k.c.t += MIN + 1;
    expect(g.check("m", 1)).toMatchObject({ ok: false, reason: "rph" });
  });
  it("shares one pool across models (all Kilo free models count against one per-IP limit)", () => {
    const g = new QuotaGuard({ "kilo:a": { pool: "kilo", rph: 2 }, "kilo:b": { pool: "kilo", rph: 2 } }, { now: clock().now });
    g.record("kilo:a", 1); g.record("kilo:b", 1);
    expect(g.check("kilo:a", 1).ok).toBe(false); expect(g.check("kilo:b", 1).ok).toBe(false);
  });
  it("a request larger than the whole per-minute token budget can never be served by that model", () => {
    const g = new QuotaGuard({ m: { tpm: 8000 } }, { now: clock().now });
    expect(g.check("m", 9000)).toMatchObject({ ok: false, reason: "too_large" });
    expect(g.check("m", 7000)).toMatchObject({ ok: true });
  });
  it("asks the caller to wait (not fail) when the minute's token window is merely full", () => {
    const k = clock(); const g = new QuotaGuard({ m: { tpm: 8000 } }, { now: k.now });
    g.record("m", 6000); k.c.t += 20_000;
    const v = g.check("m", 3000);
    expect(v.ok).toBe(true); if (v.ok) expect(v.waitMs).toBeGreaterThan(30_000 - 1000);
  });
  it("batch runs keep a reserve of the daily allowance for interactive use", () => {
    const g = new QuotaGuard({ m: { rpd: 100 } }, { now: clock().now, reserveFraction: 0.25 });
    for (let i = 0; i < 75; i++) g.record("m", 1);
    expect(g.check("m", 1, { reserve: true })).toMatchObject({ ok: false, reason: "rpd" });
    expect(g.check("m", 1).ok).toBe(true); // a live user can still use the reserve
  });
  it("a provider cooldown is honoured and expires", () => {
    const k = clock(); const g = new QuotaGuard({ m: { rpd: 100 } }, { now: k.now });
    g.penalize("m", k.c.t + 5000, "provider_limit");
    expect(g.check("m", 1)).toMatchObject({ ok: false, reason: "cooldown" });
    k.c.t += 5001; expect(g.check("m", 1).ok).toBe(true);
  });
  it("adopts the provider's own remaining-quota figure when it shows more usage than we knew about", () => {
    const g = new QuotaGuard({ m: { rpd: 100 } }, { now: clock().now });
    g.observeRemainingDaily("m", 68); expect(g.remainingDaily("m")).toBe(68);
    g.observeRemainingDaily("m", 90); expect(g.remainingDaily("m")).toBe(68); // never forgets usage because a header looked rosier
    g.observeRemainingDaily("m", -5); g.observeRemainingDaily("m", Number.NaN); expect(g.remainingDaily("m")).toBe(68);
  });
  it("persists across processes (merged, not overwritten) and survives a corrupt file", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "quota-")); const file = path.join(dir, "q.json"); const k = clock();
    try {
      const a = new QuotaGuard({ m: { rpd: 10 } }, { now: k.now, file }); const b = new QuotaGuard({ m: { rpd: 10 } }, { now: k.now, file });
      a.record("m", 1); k.c.t += 10; b.record("m", 1); k.c.t += 10; a.record("m", 1);
      expect(new QuotaGuard({ m: { rpd: 10 } }, { now: k.now, file }).remainingDaily("m")).toBe(7); // all three requests survived the interleaving
      writeFileSync(file, "{not json");
      expect(new QuotaGuard({ m: { rpd: 10 } }, { now: k.now, file }).remainingDaily("m")).toBe(10);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("never throws when the quota file cannot be written", () => {
    const g = new QuotaGuard({ m: { rpd: 10 } }, { now: clock().now, file: path.join(os.tmpdir(), "no-such-dir-\0", "q.json") });
    expect(() => g.record("m", 1)).not.toThrow();
  });
});

describe("reply hygiene found by the live supplied-intent run", () => {
  it("placeholder strings from a model are 'no value', never a dish name (S36 asked for \"None\")", () => {
    for (const v of ["None", " none ", "null", "N/A", "n/a", "undefined", "Not specified", "-", "", null, undefined, 3]) expect(cleanRequestedItem(v)).toBeNull();
    expect(cleanRequestedItem(" Chicken Biryani ")).toBe("Chicken Biryani");
    expect(cleanRequestedItem("Nonesuch Curry")).toBe("Nonesuch Curry");
  });
  it("a browse reply that lists dishes always ends with a next step; one that already asks is left alone", () => {
    expect(withNextStep("Here are options: A, B.", true)).toMatch(/Which one would you like me to add to your cart\?/);
    expect(withNextStep("Here are options: A, B.", true)).toContain("?");
    expect(withNextStep("Which one would you like?", true)).toBe("Which one would you like?");
    expect(withNextStep("Do you want A? Or B", true)).toBe("Do you want A? Or B");
    expect(withNextStep("I found nothing.", false)).toBe("I found nothing.");
  });
});

describe("user-facing wait wording", () => {
  it("never promises less than a minute and uses honest units", () => {
    const now = 1_000_000;
    expect(waitPhrase(null, now)).toBe("in a minute"); expect(waitPhrase(now - 5, now)).toBe("in a minute"); expect(waitPhrase(now + 30_000, now)).toBe("in a minute");
    expect(waitPhrase(now + 5 * 60_000 - 1, now)).toBe("in about 5 minutes"); expect(waitPhrase(now + 3 * 3_600_000, now)).toBe("in about 3 hours");
  });
});

describe("provider hint parsing", () => {
  it("parses Groq/OpenAI style durations", () => {
    expect(parseDurationMs("7h40m48s")).toBe((7 * 3600 + 40 * 60 + 48) * 1000);
    expect(parseDurationMs("14m24s")).toBe(864_000);
    expect(parseDurationMs("1.95s")).toBe(1950);
    expect(parseDurationMs("250ms")).toBe(250);
    expect(parseDurationMs("soon")).toBeNull();
  });
  it("prefers Retry-After, then reset headers, then the error text", () => {
    expect(retryAfterMs({ responseHeaders: { "Retry-After": "7" } })).toBe(7000);
    expect(retryAfterMs({ responseHeaders: { "x-ratelimit-reset-requests": "2m0s" } })).toBe(120_000);
    expect(retryAfterMs({ message: "Rate limit reached. Please try again in 14m24.5s. Need more tokens?" })).toBe(864_500);
    expect(retryAfterMs(new Error("boom"))).toBeNull();
  });
  it("classifies limit errors, tool-argument errors and exhaustion", () => {
    expect(isProviderLimit({ statusCode: 429 })).toBe(true);
    expect(isProviderLimit(new Error("Insufficient credits"))).toBe(true);
    expect(isProviderLimit(new Error("You exceeded your current quota"))).toBe(true);
    expect(isProviderLimit(new LlmUnavailableError("cart", [{ candidate: "x", outcome: "skipped_rpd" }]))).toBe(true);
    expect(isProviderLimit(new Error("some bug"))).toBe(false);
    expect(isToolArgError(new Error("Tool call validation failed: parameters for tool x did not match schema"))).toBe(true);
    expect(isToolArgError(new Error("rate limit"))).toBe(false);
  });
  it("estimates tokens pessimistically but boundedly", () => {
    expect(estimateTokens(["a".repeat(3200)], 1200)).toBe(1000 + 400);
    expect(estimateTokens([], 50)).toBe(50);
  });
});

describe("tool schemas for models that send null for optional parameters", () => {
  const schema = { type: "object", properties: { dish_id: { type: "string" }, max_total_inr: { type: "number" }, nested: { type: "object", properties: { a: { type: "string" } }, required: [] } }, required: ["dish_id"] };
  it("makes only the OPTIONAL properties nullable, recursively, and leaves required ones strict", () => {
    const out = allowNullForOptional(schema) as any;
    expect(out.properties.dish_id).toEqual({ type: "string" });
    expect(out.properties.max_total_inr.anyOf).toEqual([{ type: "number" }, { type: "null" }]);
    expect(out.properties.nested.anyOf[0].properties.a.anyOf[1]).toEqual({ type: "null" });
    expect(schema.properties.max_total_inr).toEqual({ type: "number" }); // input not mutated
  });
  it("strips nulls before our strict validation, keeping real values (including 0 and false)", () => {
    expect(stripNulls({ a: null, b: 0, c: false, d: "", e: { f: null, g: 1 }, h: [{ i: null, j: 2 }] })).toEqual({ b: 0, c: false, d: "", e: { g: 1 }, h: [{ j: 2 }] });
  });
});

describe("configuration", () => {
  it("has no Anthropic anywhere: unknown providers are rejected, defaults use only the four free providers", () => {
    const cfg = llmConfigFromEnv({ LLM_QUOTA_FILE: "off", ANTHROPIC_API_KEY: "should-be-ignored" } as never);
    const all = Object.values(cfg.roles).flat();
    expect(new Set(all.map((c) => c.provider))).toEqual(new Set(["groq", "gemini", "kilo", "openrouter"]));
    expect(JSON.stringify(cfg)).not.toMatch(/anthropic|claude/i);
    expect(() => parseChain("anthropic:claude-sonnet-5-5")).toThrow(/Invalid model spec/);
  });
  it("every role has a fallback chain except the judge, and no role depends on a single provider", () => {
    const cfg = llmConfigFromEnv({ LLM_QUOTA_FILE: "off" } as never);
    for (const role of ["router", "support", "discovery", "cart"] as const) {
      expect(cfg.roles[role].length).toBeGreaterThanOrEqual(2);
      expect(new Set(cfg.roles[role].map((c) => c.provider)).size).toBeGreaterThanOrEqual(2);
    }
  });
  it("LLM_ROLE_* replaces a role's whole chain; LLM_BUDGETS_JSON overrides allowances; bad JSON fails loudly", () => {
    const cfg = llmConfigFromEnv({ LLM_QUOTA_FILE: "off", LLM_ROLE_CART: "kilo:a:free,groq:b", LLM_BUDGETS_JSON: JSON.stringify({ "groq:b": { rpd: 7 } }) } as never);
    expect(cfg.roles.cart).toEqual([{ provider: "kilo", model: "a:free" }, { provider: "groq", model: "b" }]);
    expect(cfg.budgets["groq:b"]).toEqual({ rpd: 7 });
    expect(() => llmConfigFromEnv({ LLM_BUDGETS_JSON: "{" } as never)).toThrow(/valid JSON/);
  });
  it("batch evaluation purpose is opt-in and the quota file can be switched off", () => {
    expect(llmConfigFromEnv({ LLM_QUOTA_FILE: "off" } as never).purpose).toBe("interactive");
    expect(llmConfigFromEnv({ LLM_PURPOSE: "eval", LLM_QUOTA_FILE: "off" } as never)).toMatchObject({ purpose: "eval", quotaFile: null });
  });
});

// ---- the real client, driven by scripted provider behaviour ----
const A: ModelConfig = { provider: "groq", model: "A" }, B: ModelConfig = { provider: "kilo", model: "B:free" }, C: ModelConfig = { provider: "gemini", model: "C" };
const reply = (json: unknown) => ({ finishReason: { unified: "stop", raw: "stop" }, usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } }, content: [{ type: "text", text: JSON.stringify(json) }], warnings: [] });
const apiErr = (status: number, message: string, headers: Record<string, string> = {}) => new APICallError({ message, url: "https://x", requestBodyValues: {}, statusCode: status, responseHeaders: headers, isRetryable: false });
const Out = z.object({ ok: z.boolean() });

function llmWith(chain: ModelConfig[], behaviour: Record<string, () => unknown>, extra: Partial<LlmConfig> = {}) {
  const calls: string[] = [];
  const cfg: LlmConfig = { roles: { router: chain, support: chain, discovery: chain, cart: chain, judge: chain }, keys: { groq: "k", kilo: "k", gemini: "k", openrouter: "k" },
    budgets: { "groq:A": { rpd: 100 } }, purpose: "interactive", stepTimeoutMs: 5000, maxWaitMs: 50, quotaFile: null, ...extra };
  const llm = new AiSdkLlm(cfg, new QuotaGuard(cfg.budgets, { file: null }));
  (llm as unknown as { model: (c: ModelConfig) => unknown }).model = (c) => new MockLanguageModelV4({ doGenerate: async () => { calls.push(`${c.provider}:${c.model}`); return behaviour[`${c.provider}:${c.model}`]!() as never; } });
  return { llm, calls };
}
const ask = (llm: AiSdkLlm) => llm.object({ role: "router", system: "s", prompt: "p", schema: Out });

describe("model chain (real client code path, scripted providers)", () => {
  it("serves from the primary when it is healthy", async () => {
    const { llm, calls } = llmWith([A, B], { "groq:A": () => reply({ ok: true }), "kilo:B:free": () => reply({ ok: false }) });
    expect((await ask(llm)).value).toEqual({ ok: true }); expect(calls).toEqual(["groq:A"]);
  });
  it("a 429 moves the turn to the next model, and the exhausted one is then skipped WITHOUT spending another request", async () => {
    const { llm, calls } = llmWith([A, B], { "groq:A": () => { throw apiErr(429, "Rate limit reached. Please try again in 14m24s", { "retry-after": "864" }); }, "kilo:B:free": () => reply({ ok: true }) });
    expect((await ask(llm)).value).toEqual({ ok: true });
    await ask(llm); await ask(llm);
    expect(calls.filter((c) => c === "groq:A").length).toBe(1);        // tried once, then on cooldown for the time Groq asked
    expect(calls.filter((c) => c === "kilo:B:free").length).toBe(3);
    expect(llm.incidents().some((i) => i.from === "groq:A" && i.to === "kilo:B:free")).toBe(true);
  });
  it("walks the whole chain and, when every model is exhausted, fails with an infrastructure error naming each attempt", async () => {
    const lim = () => { throw apiErr(429, "quota exceeded"); };
    const { llm } = llmWith([A, B, C], { "groq:A": lim, "kilo:B:free": lim, "gemini:C": lim });
    const e = (await ask(llm).catch((x: unknown) => x)) as LlmUnavailableError;
    expect(e).toBeInstanceOf(LlmUnavailableError);
    expect(e.attempts.map((a) => a.candidate)).toEqual(["groq:A", "kilo:B:free", "gemini:C"]);
    expect(isProviderLimit(e)).toBe(true);
  });
  it("reports the earliest time any model is expected back, so the user is told the truth", async () => {
    const { llm } = llmWith([A, B], { "groq:A": () => { throw apiErr(429, "limit", { "retry-after": "600" }); }, "kilo:B:free": () => { throw apiErr(429, "limit", { "retry-after": "90" }); } });
    const e = (await ask(llm).catch((x: unknown) => x)) as LlmUnavailableError;
    expect(e.retryAtMs).not.toBeNull();
    const mins = (e.retryAtMs! - Date.now()) / 60_000; expect(mins).toBeGreaterThan(1); expect(mins).toBeLessThan(2); // 90 s, the sooner of the two
  });
  it("a candidate whose known daily allowance is spent is never called", async () => {
    const { llm, calls } = llmWith([A, B], { "groq:A": () => reply({ ok: true }), "kilo:B:free": () => reply({ ok: true }) }, { budgets: { "groq:A": { rpd: 2 } } });
    for (let i = 0; i < 4; i++) await ask(llm);
    expect(calls.filter((c) => c === "groq:A").length).toBe(2); expect(calls.filter((c) => c === "kilo:B:free").length).toBe(2);
  });
  it("a model without an API key is skipped, not crashed on", async () => {
    const { llm, calls } = llmWith([A, B], { "groq:A": () => reply({ ok: true }), "kilo:B:free": () => reply({ ok: true }) }, { keys: { kilo: "k" } });
    await ask(llm); expect(calls).toEqual(["kilo:B:free"]);
  });
  it("a one-off invalid tool call is retried on the same model and does NOT bench the model", async () => {
    let n = 0;
    const { llm, calls } = llmWith([A, B], { "groq:A": () => { if (n++ === 0) throw apiErr(400, "Tool call validation failed: parameters for tool x did not match schema"); return reply({ ok: true }); }, "kilo:B:free": () => reply({ ok: false }) });
    expect((await ask(llm)).value).toEqual({ ok: true }); expect(calls).toEqual(["groq:A", "groq:A"]);
    await ask(llm); expect(calls[calls.length - 1]).toBe("groq:A"); // still in service
  });
  it("a request a model cannot serve (HTTP 400) falls through to the next model and benches the first briefly", async () => {
    const { llm, calls } = llmWith([A, B], { "groq:A": () => { throw apiErr(400, "response_format not supported"); }, "kilo:B:free": () => reply({ ok: true }) });
    await ask(llm); await ask(llm);
    expect(calls.filter((c) => c === "groq:A").length).toBe(1);
  });
  it("batch runs refuse to touch the reserved share of a daily allowance", async () => {
    const { llm, calls } = llmWith([A, B], { "groq:A": () => reply({ ok: true }), "kilo:B:free": () => reply({ ok: true }) }, { purpose: "eval", budgets: { "groq:A": { rpd: 4 } } });
    for (let i = 0; i < 4; i++) await ask(llm);
    expect(calls.filter((c) => c === "groq:A").length).toBe(3); // 25% of 4 kept back
  });
  it("waits a few seconds for the preferred model's per-minute window instead of spending a scarcer fallback", async () => {
    let off = -59_900; const guard = new QuotaGuard({ "groq:A": { rpm: 1 } }, { now: () => Date.now() + off, file: null });
    const { llm, calls } = llmWith([A, B], { "groq:A": () => reply({ ok: true }), "kilo:B:free": () => reply({ ok: false }) }, { maxWaitMs: 2000, budgets: { "groq:A": { rpm: 1 } } });
    (llm as unknown as { quota: QuotaGuard }).quota = guard;
    guard.record("groq:A", 1); off = 0;           // the previous request is 59.9 s old: the window clears in ~100 ms
    expect((await ask(llm)).value).toEqual({ ok: true }); expect(calls).toEqual(["groq:A"]);
  });
  it("does NOT wait when the window is far from clearing; it moves on immediately", async () => {
    const guard = new QuotaGuard({ "groq:A": { rpm: 1 } }, { file: null });
    const { llm, calls } = llmWith([A, B], { "groq:A": () => reply({ ok: true }), "kilo:B:free": () => reply({ ok: true }) }, { maxWaitMs: 2000 });
    (llm as unknown as { quota: QuotaGuard }).quota = guard; guard.record("groq:A", 1);
    const t0 = Date.now(); await ask(llm);
    expect(calls).toEqual(["kilo:B:free"]); expect(Date.now() - t0).toBeLessThan(1500);
  });
  it("records which model actually served each role (for honest run metadata)", async () => {
    const { llm } = llmWith([A, B], { "groq:A": () => { throw apiErr(429, "limit"); }, "kilo:B:free": () => reply({ ok: true }) });
    await ask(llm);
    expect(llm.ledger().map((e) => [e.role, e.model])).toEqual([["router", "B:free"]]);
  });
});


// ---- streaming (tool loops): the path that crashed the process on a provider-side validation error ----
const usageV = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };
const streamOf = (parts: unknown[]) => ({ stream: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p); c.close(); } }) });
const okStream = (text: string) => streamOf([{ type: "stream-start", warnings: [] }, { type: "text-start", id: "1" }, { type: "text-delta", id: "1", delta: text }, { type: "text-end", id: "1" }, { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: usageV }]);
const errStream = (status: number, message: string) => streamOf([{ type: "stream-start", warnings: [] }, { type: "error", error: apiErr(status, message) }]);
const toolStream = (input: unknown) => streamOf([{ type: "stream-start", warnings: [] }, { type: "tool-call", toolCallId: "t1", toolName: "add_to_cart", input: JSON.stringify(input) }, { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage: usageV }]);
function streamingLlm(chain: ModelConfig[], behaviour: Record<string, () => unknown>) {
  const calls: string[] = [];
  const cfg: LlmConfig = { roles: { router: chain, support: chain, discovery: chain, cart: chain, judge: chain }, keys: { groq: "k", kilo: "k", gemini: "k", openrouter: "k" }, budgets: {}, purpose: "interactive", stepTimeoutMs: 5000, maxWaitMs: 50, quotaFile: null };
  const llm = new AiSdkLlm(cfg, new QuotaGuard({}, { file: null }));
  (llm as unknown as { model: (c: ModelConfig) => unknown }).model = (c) => new MockLanguageModelV4({ doStream: async () => { calls.push(`${c.provider}:${c.model}`); return behaviour[`${c.provider}:${c.model}`]!() as never; } });
  return { llm, calls };
}
const step = (llm: AiSdkLlm, onText?: (d: string) => void) => llm.step({ role: "cart", system: "s", messages: [{ role: "user", content: "hi" }], tools: [{ name: "add_to_cart", description: "d", inputSchema: { type: "object", properties: { dish_id: { type: "string" }, quantity: { type: "number" } }, required: ["dish_id"] } }], ...(onText ? { onText } : {}) });

describe("streaming steps", () => {
  it("returns text and usage from a healthy stream", async () => {
    const { llm } = streamingLlm([A], { "groq:A": () => okStream("hello") });
    const r = await step(llm); expect(r.text).toBe("hello"); expect(r.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
  });
  it("a provider error inside the stream falls back to the next model and does not leave an unhandled rejection behind", async () => {
    const unhandled: unknown[] = []; const h = (e: unknown) => unhandled.push(e); process.on("unhandledRejection", h);
    try {
      const { llm, calls } = streamingLlm([A, B], { "groq:A": () => errStream(429, "rate limit"), "kilo:B:free": () => okStream("from B") });
      expect((await step(llm)).text).toBe("from B"); expect(calls).toEqual(["groq:A", "kilo:B:free"]);
      await new Promise((r) => setTimeout(r, 50)); // let any stray rejection surface
      expect(unhandled).toEqual([]);
    } finally { process.off("unhandledRejection", h); }
  });
  it("an invalid tool call in the stream is retried, then served by the next model, without crashing", async () => {
    const unhandled: unknown[] = []; const h = (e: unknown) => unhandled.push(e); process.on("unhandledRejection", h);
    try {
      const { llm, calls } = streamingLlm([A, B], { "groq:A": () => errStream(400, "Tool call validation failed: parameters for tool preview_order did not match schema: expected number, but got null"), "kilo:B:free": () => okStream("ok") });
      expect((await step(llm)).text).toBe("ok"); expect(calls).toEqual(["groq:A", "groq:A", "kilo:B:free"]);
      await new Promise((r) => setTimeout(r, 50)); expect(unhandled).toEqual([]);
    } finally { process.off("unhandledRejection", h); }
  });
  it("nulls the model sends for optional arguments are removed before the tool runs", async () => {
    const { llm } = streamingLlm([A], { "groq:A": () => toolStream({ dish_id: "D0001", quantity: null }) });
    const r = await step(llm); expect(r.toolCalls).toEqual([{ id: "t1", name: "add_to_cart", input: { dish_id: "D0001" } }]);
  });
  it("once text has reached the user, a later failure is NOT retried on another model (no duplicated reply)", async () => {
    const parts = () => streamOf([{ type: "stream-start", warnings: [] }, { type: "text-start", id: "1" }, { type: "text-delta", id: "1", delta: "partial " }, { type: "error", error: apiErr(503, "overloaded") }]);
    const { llm, calls } = streamingLlm([A, B], { "groq:A": parts, "kilo:B:free": () => okStream("second") });
    const seen: string[] = [];
    await expect(step(llm, (d) => seen.push(d))).rejects.toBeTruthy();
    expect(seen.join("")).toBe("partial "); expect(calls).toEqual(["groq:A"]);
  });
});

void [existsSync, HOUR];
