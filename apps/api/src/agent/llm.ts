import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { generateText, jsonSchema, Output, streamText, tool, type ModelMessage } from "ai";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { QuotaGuard, type Budget } from "./quota.js";

export type Role = "router" | "discovery" | "cart" | "support" | "judge";
export interface ToolDef { name: string; description: string; inputSchema: Record<string, unknown> }
export interface ToolCall { id: string; name: string; input: Record<string, unknown> }
export interface Usage { inputTokens: number; outputTokens: number }
export interface StepResult { text: string; toolCalls: ToolCall[]; responseMessages: ModelMessage[]; usage: Usage; model: string }
export interface UsageEntry { role: Role; model: string; calls: number; inputTokens: number; outputTokens: number; ms: number }

/** Everything the agent needs from an LLM. Real impl below; tests inject a scripted fake. */
export interface LlmClient {
  step(a: { role: Role; system: string; messages: ModelMessage[]; tools: ToolDef[]; onText?: (d: string) => void; signal?: AbortSignal }): Promise<StepResult>;
  object<T>(a: { role: Role; system: string; prompt: string; schema: z.ZodType<T>; signal?: AbortSignal }): Promise<{ value: T; usage: Usage; model: string }>;
  ledger(): UsageEntry[];
}

export type Provider = "groq" | "gemini" | "openrouter" | "kilo";
export interface ModelConfig { provider: Provider; model: string }
export interface LlmConfig {
  /** Ordered candidates per role: the first usable one is called; the rest are fallbacks. */
  roles: Record<Role, ModelConfig[]>;
  keys: Partial<Record<Provider, string | undefined>>;
  budgets: Record<string, Budget>;
  /** "eval" keeps a share of every daily allowance untouched so a batch run can never starve the live demo. */
  purpose: "interactive" | "eval";
  stepTimeoutMs: number;
  /** Longest we will wait for a token-per-minute window to clear before trying the next candidate. */
  maxWaitMs: number;
  quotaFile: string | null;
}

export const KILO_BASE_URL = "https://api.kilo.ai/api/gateway";
export const candKey = (c: ModelConfig) => `${c.provider}:${c.model}`;

/**
 * Published or measured free-tier allowances (verified 2026-12-22 with the project's own keys; see ARCHITECTURE.md "LLM roles and quotas").
 * Every figure can be overridden with LLM_BUDGETS_JSON because providers change them without notice.
 *  groq        per MODEL: 100 requests/day, 8,000 tokens/minute (read from the x-ratelimit-* response headers)
 *  gemini      per project; the free tier publishes no fixed figures, so these are deliberately conservative guesses and the
 *              provider's own 429 (honoured via cooldown) is the authority
 *  kilo        200 requests/hour per IP, shared by ALL free models (Kilo docs)
 *  openrouter  50 requests/day in total for free models while less than $10 credit has ever been bought (GET /api/v1/key)
 */
export const DEFAULT_BUDGETS: Record<string, Budget> = {
  "groq:openai/gpt-oss-20b": { rpd: 100, rpm: 25, tpm: 8000 },
  "groq:openai/gpt-oss-120b": { rpd: 100, rpm: 25, tpm: 8000 },
  "groq:qwen/qwen3.8-27b": { rpd: 100, rpm: 25, tpm: 8000 },
};
const POOL_BUDGETS: { match: (k: string) => boolean; budget: Budget }[] = [
  { match: (k) => k.startsWith("kilo:"), budget: { pool: "kilo", rph: 170 } },       // 200/h documented; keep 15% headroom for retries
  { match: (k) => k.startsWith("openrouter:"), budget: { pool: "openrouter", rpd: 45, rpm: 15 } }, // 50/day, 20/min documented
  { match: (k) => k.startsWith("gemini:"), budget: { pool: "gemini", rpm: 10, rpd: 250 } },
];
export function budgetFor(key: string, overrides: Record<string, Budget> = {}): Budget | undefined {
  return overrides[key] ?? DEFAULT_BUDGETS[key] ?? POOL_BUDGETS.find((p) => p.match(key))?.budget;
}

/**
 * Role -> ordered candidates. Principle: no single provider carries everything, and no role depends on one model that a
 * free-tier limit can switch off. Safety never depends on which model answers: diet, allergens, budget, confirmation and
 * placement are enforced by the server (packages/core + ops), so falling back to a different model cannot weaken them.
 */
const G20: ModelConfig = { provider: "groq", model: "openai/gpt-oss-20b" };
const G120: ModelConfig = { provider: "groq", model: "openai/gpt-oss-120b" };
const GEM: ModelConfig = { provider: "gemini", model: "gemini-3.5-flash-lite" };
const KILO_NEMO: ModelConfig = { provider: "kilo", model: "nvidia/nemotron-3.5-super-vl:free" };
export const DEFAULT_ROLE_CHAINS: Record<Role, ModelConfig[]> = {
  router: [G20, KILO_NEMO, GEM],
  support: [G20, KILO_NEMO, GEM],
  discovery: [GEM, KILO_NEMO, G120],
  cart: [G120, KILO_NEMO, GEM],
  judge: [{ provider: "openrouter", model: "nvidia/nemotron-3.5-super-vl:free" }],
};

const CHAIN_ITEM = /^(groq|gemini|openrouter|kilo):(.+)$/;
export function parseChain(spec: string): ModelConfig[] {
  return spec.split(",").map((x) => x.trim()).filter(Boolean).map((x) => {
    const m = CHAIN_ITEM.exec(x);
    if (!m) throw new Error(`Invalid model spec "${x}". Use provider:model[,provider:model...] with provider one of groq, gemini, openrouter, kilo.`);
    return { provider: m[1] as Provider, model: m[2]! };
  });
}

export function llmConfigFromEnv(e: NodeJS.ProcessEnv = process.env): LlmConfig {
  const roles = structuredClone(DEFAULT_ROLE_CHAINS);
  // Per-role override: LLM_ROLE_CART=groq:openai/gpt-oss-120b,kilo:nvidia/nemotron-3.5-super-vl:free (a comma list is a fallback chain).
  // The run metadata records the effective chains, so a substituted evaluation is never passed off as the default configuration.
  for (const role of Object.keys(roles) as Role[]) {
    const o = e[`LLM_ROLE_${role.toUpperCase()}`];
    if (o && o.trim()) roles[role] = parseChain(o);
  }
  let overrides: Record<string, Budget> = {};
  if (e.LLM_BUDGETS_JSON) { try { overrides = JSON.parse(e.LLM_BUDGETS_JSON); } catch { throw new Error("LLM_BUDGETS_JSON is not valid JSON."); } }
  const budgets: Record<string, Budget> = {};
  for (const chain of Object.values(roles)) for (const c of chain) { const b = budgetFor(candKey(c), overrides); if (b) budgets[candKey(c)] = b; }
  return {
    roles, budgets,
    keys: { groq: e.GROQ_API_KEY, gemini: e.GEMINI_API_KEY, openrouter: e.OPENROUTER_API_KEY, kilo: e.KILO_API_KEY },
    purpose: e.LLM_PURPOSE === "eval" ? "eval" : "interactive",
    stepTimeoutMs: Number(e.LLM_STEP_TIMEOUT_MS ?? 45_000),
    maxWaitMs: Number(e.LLM_MAX_WAIT_MS ?? 8_000),
    quotaFile: e.LLM_QUOTA_FILE === "off" ? null : (e.LLM_QUOTA_FILE ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.llm-quota.json")),
  };
}

/** USD per 1M tokens, supplied by the operator. We never guess prices: unset → cost is reported as null. */
export function costUsd(entries: UsageEntry[], pricingJson = process.env.LLM_PRICING_JSON): number | null {
  if (!pricingJson) return null;
  let p: Record<string, { in: number; out: number }>;
  try { p = JSON.parse(pricingJson); } catch { return null; }
  let total = 0;
  for (const e of entries) { const m = p[e.model]; if (!m) return null; total += (e.inputTokens * m.in + e.outputTokens * m.out) / 1e6; }
  return total;
}

/** Raised when every candidate for a role is exhausted or failing. Treated as an infrastructure condition, never an agent decision. */
export class LlmUnavailableError extends Error {
  /** Earliest moment any candidate is expected to be usable again (ms epoch), when known. */
  readonly retryAtMs: number | null;
  constructor(public readonly role: Role, public readonly attempts: { candidate: string; outcome: string; retryAtMs?: number }[], cause?: unknown) {
    super(`llm_unavailable: no model could serve role "${role}" (${attempts.map((x) => `${x.candidate}: ${x.outcome}`).join("; ")})`, { cause });
    const at = attempts.map((a) => a.retryAtMs).filter((x): x is number => typeof x === "number" && Number.isFinite(x));
    this.retryAtMs = at.length ? Math.min(...at) : null;
  }
}

/** "7h40m48s", "14m24s", "1.95s", "250ms" -> milliseconds (null if unparseable). */
export function parseDurationMs(s: string): number | null {
  const m = /^(?:(\d+(?:\.\d+)?)d)?(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/.exec(s.trim());
  if (!m || !m[0]) return null;
  const [, d, h, mi, sec, ms] = m.map((x) => (x === undefined ? 0 : Number(x)));
  return ((d ?? 0) * 86400 + (h ?? 0) * 3600 + (mi ?? 0) * 60 + (sec ?? 0)) * 1000 + (ms ?? 0);
}
/** How long the PROVIDER says to wait, from headers or the error text. Null when it says nothing. */
export function retryAfterMs(e: unknown): number | null {
  const h = (e as { responseHeaders?: Record<string, string> })?.responseHeaders ?? {};
  const get = (k: string) => Object.entries(h).find(([x]) => x.toLowerCase() === k)?.[1];
  const ra = get("retry-after");
  if (ra !== undefined) { const n = Number(ra); if (Number.isFinite(n)) return Math.round(n * 1000); }
  for (const k of ["x-ratelimit-reset-requests", "x-ratelimit-reset-tokens"]) { const v = get(k); const d = v ? parseDurationMs(v) : null; if (d !== null) return d; }
  const msg = String((e as { message?: string })?.message ?? e);
  const t = /try again in ([0-9hms.]+)/i.exec(msg) ?? /retry in ([0-9hms.]+)/i.exec(msg);
  return t ? parseDurationMs(t[1]!.replace(/\.$/, "")) : null;
}
/** Rough but deliberately pessimistic token estimate used only for budgeting (providers report exact usage afterwards). */
export function estimateTokens(parts: unknown[], maxOutput: number): number {
  let chars = 0; for (const p of parts) chars += typeof p === "string" ? p.length : JSON.stringify(p ?? "").length;
  return Math.ceil(chars / 3.2) + Math.min(maxOutput, 400); // outputs are usually far below the cap
}

export class AiSdkLlm implements LlmClient {
  private entries = new Map<string, UsageEntry>();
  private incidents_: { role: Role; from: string; to: string | null; why: string }[] = [];
  readonly quota: QuotaGuard;
  constructor(private cfg: LlmConfig, quota?: QuotaGuard) {
    this.quota = quota ?? sharedGuard(cfg);
  }

  ledger(): UsageEntry[] { return [...this.entries.values()]; }
  /** Every time a candidate was skipped or failed and another model served (or nothing could). Surfaced in run metadata. */
  incidents() { return [...this.incidents_]; }
  private record(role: Role, model: string, u: Usage, ms: number) {
    const k = `${role}|${model}`;
    const e = this.entries.get(k) ?? { role, model, calls: 0, inputTokens: 0, outputTokens: 0, ms: 0 };
    e.calls++; e.inputTokens += u.inputTokens; e.outputTokens += u.outputTokens; e.ms += ms;
    this.entries.set(k, e);
  }
  private model(c: ModelConfig) {
    const key = this.cfg.keys[c.provider];
    if (!key) throw new Error(`No API key configured for ${c.provider}`);
    if (c.provider === "groq") return createGroq({ apiKey: key })(c.model);
    if (c.provider === "openrouter") return createOpenRouter({ apiKey: key })(c.model);
    if (c.provider === "kilo") return createOpenRouter({ apiKey: key, baseURL: KILO_BASE_URL })(c.model); // Kilo's gateway speaks the OpenRouter dialect
    return createGoogleGenerativeAI({ apiKey: key })(c.model);
  }

  /**
   * Walk the role's chain. For each candidate: skip it (without spending a request) if its known allowance is used up,
   * wait briefly if only a per-minute token window is full, otherwise call it. A provider limit/overload puts the candidate
   * on cooldown for as long as the provider asked and the next candidate serves the turn.
   * `streamed()` reports whether partial text already reached the user: after that we must not switch models (it would duplicate output).
   */
  private async withResilience<T>(role: Role, estTokens: number, fn: (c: ModelConfig) => Promise<T>, streamed: () => boolean = () => false, signal?: AbortSignal): Promise<T> {
    const attempts: { candidate: string; outcome: string; retryAtMs?: number }[] = [];
    let lastErr: unknown;
    const chain = this.cfg.roles[role];
    for (let idx = 0; idx < chain.length; idx++) {
      const c = chain[idx]!; const key = candKey(c);
      if (!this.cfg.keys[c.provider]) { attempts.push({ candidate: key, outcome: "no_key" }); continue; }
      let v = this.quota.check(key, estTokens, { reserve: this.cfg.purpose === "eval" });
      // A per-minute cap that clears in a few seconds is cheaper to wait out than to spend a scarcer fallback pool (Kilo's hourly budget).
      if (!v.ok && v.reason === "rpm") {
        const w = v.retryAtMs - Date.now();
        if (w > 0 && w <= this.cfg.maxWaitMs) { await sleep(w + 50); v = this.quota.check(key, estTokens, { reserve: this.cfg.purpose === "eval" }); }
      }
      if (!v.ok) { attempts.push({ candidate: key, outcome: `skipped_${v.reason}`, retryAtMs: v.retryAtMs }); this.noteSkip(role, key, chain[idx + 1], v.reason); continue; }
      if (v.waitMs > 0) {
        if (v.waitMs > this.cfg.maxWaitMs) { attempts.push({ candidate: key, outcome: "skipped_tpm_wait" }); this.noteSkip(role, key, chain[idx + 1], "tpm"); continue; }
        await sleep(v.waitMs + 50);
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        const t = Date.now();
        signal?.throwIfAborted();
        try { const r = await fn(c); return r; }
        catch (e) {
          lastErr = e; logFail(role, c, e, Date.now() - t, attempt);
          this.quota.record(key, 0); // the request reached the provider, so it counts against request caps
          signal?.throwIfAborted();
          if (streamed()) throw e;   // text already left for the user: switching model now would duplicate it
          const limit = isProviderLimit(e); const argErr = isToolArgError(e); const transient = isTransient(e) || argErr;
          if (argErr && attempt === 1) { attempts.push({ candidate: key, outcome: "bad_tool_call" }); break; } // this generation was invalid; the model is fine, so no cooldown
          if (limit || (transient && attempt === 1)) {
            const asked = retryAfterMs(e);
            const code = (e as { statusCode?: number })?.statusCode;
            const fallbackMs = code === 402 || /credit|insufficient|payment/i.test(String((e as Error)?.message)) ? 3_600_000 : limit ? 60_000 : 20_000;
            const until = Date.now() + Math.min(Math.max(asked ?? fallbackMs, 1_000), 24 * 3_600_000);
            this.quota.penalize(key, until, limit ? "provider_limit" : "provider_error");
            attempts.push({ candidate: key, outcome: limit ? "provider_limit" : "provider_error", retryAtMs: until });
            break;
          }
          if (!transient) { // a request this model cannot satisfy (e.g. no structured-output support): do not hammer it
            this.quota.penalize(key, Date.now() + 120_000, "rejected_request");
            attempts.push({ candidate: key, outcome: "rejected" }); break;
          }
          await sleep(400 * (attempt + 1));
        }
      }
      this.noteSkip(role, key, chain[idx + 1], attempts[attempts.length - 1]?.outcome ?? "failed");
    }
    throw new LlmUnavailableError(role, attempts.length ? attempts : [{ candidate: "(none)", outcome: "no_candidates" }], lastErr);
  }
  private syncFromHeaders(c: ModelConfig, headers: Record<string, string> | undefined) {
    if (c.provider !== "groq" || !headers) return;
    const v = Object.entries(headers).find(([k]) => k.toLowerCase() === "x-ratelimit-remaining-requests")?.[1];
    if (v !== undefined) this.quota.observeRemainingDaily(candKey(c), Number(v));
  }
  private noteSkip(role: Role, from: string, next: ModelConfig | undefined, why: string) {
    this.incidents_.push({ role, from, to: next ? candKey(next) : null, why });
    if (this.incidents_.length > 500) this.incidents_.shift();
  }

  async step(a: Parameters<LlmClient["step"]>[0]): Promise<StepResult> {
    let streamedText = false;
    const est = estimateTokens([a.system, a.messages, a.tools], 1200);
    return this.withResilience(a.role, est, async (c) => {
      const t0 = Date.now();
      const lenient = c.provider !== "gemini";
      const tools = Object.fromEntries(a.tools.map((t) => [t.name, tool({ description: t.description, inputSchema: jsonSchema((lenient ? allowNullForOptional(t.inputSchema) : t.inputSchema) as never) } as never)])) as never;
      const r = streamText({
        model: this.model(c), system: a.system, messages: a.messages, maxOutputTokens: 1200,
        ...(a.tools.length ? { tools } : {}), ...providerOptionsFor(c, a.role),
        abortSignal: a.signal ? AbortSignal.any([a.signal, AbortSignal.timeout(this.cfg.stepTimeoutMs)]) : AbortSignal.timeout(this.cfg.stepTimeoutMs),
      } as never) as ReturnType<typeof streamText>;
      // A failed stream also rejects these derived promises; nobody awaits them on the error path, and an unhandled rejection would kill the process.
      for (const p of [r.response, r.usage, r.finishReason, r.text] as Promise<unknown>[]) p.catch(() => undefined);
      let text = ""; const toolCalls: ToolCall[] = [];
      for await (const p of r.fullStream) {
        if (p.type === "text-delta") { text += p.text; if (p.text) streamedText = true; a.onText?.(p.text); }
        else if (p.type === "tool-call") toolCalls.push({ id: p.toolCallId, name: p.toolName, input: stripNulls((p.input ?? {}) as Record<string, unknown>) });
        else if (p.type === "error") throw (p as { error: unknown }).error;
      }
      const resp = await r.response; const u = await r.usage;
      const usage = { inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0 };
      this.record(a.role, c.model, usage, Date.now() - t0);
      this.quota.record(candKey(c), usage.inputTokens + usage.outputTokens);
      this.syncFromHeaders(c, (resp as { headers?: Record<string, string> }).headers);
      return { text, toolCalls, responseMessages: resp.messages as ModelMessage[], usage, model: c.model };
    }, () => streamedText, a.signal);
  }

  async object<T>(a: Parameters<LlmClient["object"]>[0] & { schema: z.ZodType<T> }) {
    const est = estimateTokens([a.system, a.prompt], a.role === "judge" ? 3000 : 600);
    return this.withResilience(a.role, est, async (c) => {
      const t0 = Date.now();
      const r = await generateText({
        model: this.model(c), system: a.system, prompt: a.prompt, output: Output.object({ schema: a.schema as never }), maxOutputTokens: a.role === "judge" ? 3000 : 600,
        ...providerOptionsFor(c, a.role),
        abortSignal: a.signal ? AbortSignal.any([a.signal, AbortSignal.timeout(this.cfg.stepTimeoutMs)]) : AbortSignal.timeout(this.cfg.stepTimeoutMs),
      } as never) as { output: unknown; usage: { inputTokens?: number; outputTokens?: number } };
      const usage = { inputTokens: r.usage.inputTokens ?? 0, outputTokens: r.usage.outputTokens ?? 0 };
      this.record(a.role, c.model, usage, Date.now() - t0);
      this.quota.record(candKey(c), usage.inputTokens + usage.outputTokens);
      this.syncFromHeaders(c, (r as unknown as { response?: { headers?: Record<string, string> } }).response?.headers);
      return { value: a.schema.parse(r.output), usage, model: c.model };
    }, undefined, a.signal);
  }
}
/**
 * Hidden "reasoning" tokens count against both quota and the output cap, and for classification they add cost without accuracy
 * (measured: a free Nemotron model spent 478-868 reasoning tokens to emit a 110-token router answer, and sometimes ran out of cap
 * before producing any JSON). So structured classification roles ask for no reasoning; the judge may think briefly.
 */
export function providerOptionsFor(c: ModelConfig, role: Role): Record<string, unknown> {
  if (c.provider === "openrouter" || c.provider === "kilo") return { providerOptions: { openrouter: { reasoning: role === "judge" ? { effort: "low" } : { enabled: false } } } };
  // gpt-oss models always reason; "low" keeps the hidden tokens (and the 8K tokens-per-minute window) small.
  if (c.provider === "groq" && c.model.startsWith("openai/gpt-oss")) return { providerOptions: { groq: { reasoningEffort: "low" } } };
  return {};
}
const guards = new Map<string, QuotaGuard>();
/** One guard per quota file, so the API server and every request share the same accounting. */
function sharedGuard(cfg: LlmConfig): QuotaGuard {
  const id = `${cfg.quotaFile ?? "memory"}|${cfg.purpose}|${JSON.stringify(cfg.budgets)}`;
  let g = guards.get(id);
  if (!g) { g = new QuotaGuard(cfg.budgets, { file: cfg.quotaFile }); guards.set(id, g); }
  return g;
}
function logFail(role: Role, c: ModelConfig, e: unknown, ms: number, attempt: number) {
  console.error(JSON.stringify({ level: "warn", msg: "llm_attempt_failed", role, provider: c.provider, model: c.model, attempt, ms, error: String((e as { message?: string })?.message ?? e).slice(0, 400) }));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Provider quota / rate-limit / capacity exhaustion: an infrastructure condition, never an agent decision. */
export function isProviderLimit(e: unknown): boolean {
  const s = String((e as { message?: string })?.message ?? e).toLowerCase();
  const code = (e as { statusCode?: number })?.statusCode;
  return code === 429 || code === 402 || /llm_unavailable|rate limit|quota|high demand|overloaded|requests per day|resource.?exhausted|try again in|credits|insufficient|payment required|can only afford/.test(s);
}
function isTransient(e: unknown): boolean {
  const s = String((e as { message?: string })?.message ?? e).toLowerCase();
  const code = (e as { statusCode?: number })?.statusCode;
  return code === 429 || (code !== undefined && code >= 500) || /timeout|timed out|aborted|econnreset|fetch failed|overloaded|rate limit|high demand|unavailable|try again later/.test(s);
}

/**
 * Models in the gpt-oss family fill OPTIONAL tool parameters with null instead of omitting them, and Groq validates arguments
 * server-side against the schema it was given, rejecting the whole call. So optional properties are declared nullable to the model,
 * and nulls are removed again before our own (strict) validation runs. Required properties are left exactly as they are.
 */
export function allowNullForOptional(schema: unknown): unknown {
  if (!schema || typeof schema !== "object") return schema;
  if (Array.isArray(schema)) return schema.map(allowNullForOptional);
  const s = { ...(schema as Record<string, unknown>) };
  const props = s.properties as Record<string, unknown> | undefined;
  if (props && typeof props === "object") {
    const req = new Set(Array.isArray(s.required) ? (s.required as string[]) : []);
    s.properties = Object.fromEntries(Object.entries(props).map(([k, v]) => {
      const inner = allowNullForOptional(v);
      return [k, req.has(k) ? inner : { anyOf: [inner, { type: "null" }] }];
    }));
  }
  if (s.items) s.items = allowNullForOptional(s.items);
  return s;
}
export function stripNulls<T>(v: T): T {
  if (Array.isArray(v)) return v.map(stripNulls) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== null).map(([k, x]) => [k, stripNulls(x)])) as T;
  return v;
}
/** The model produced a tool call our schema rejects. A property of that one generation, not of the model or the account. */
export function isToolArgError(e: unknown): boolean {
  return /tool call validation failed|did not match schema|invalid (tool )?arguments|failed to call a function|failed_generation/i.test(String((e as { message?: string })?.message ?? e));
}

/** Message helpers (AI SDK message shapes). */
export const toolResultMessage = (id: string, name: string, value: unknown): ModelMessage =>
  ({ role: "tool", content: [{ type: "tool-result", toolCallId: id, toolName: name, output: { type: "json", value: value as never } }] }) as ModelMessage;
