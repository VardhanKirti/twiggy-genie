import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { generateText, jsonSchema, Output, streamText, tool, type ModelMessage } from "ai";
import { z } from "zod";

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

export interface ModelConfig { provider: "groq" | "gemini" | "anthropic" | "openrouter"; model: string }
export interface LlmConfig {
  roles: Record<Role, ModelConfig>;
  keys: { groq?: string | undefined; gemini?: string | undefined; anthropic?: string | undefined; openrouter?: string | undefined };
  allowFallback: boolean;
  fallback: Record<Role, ModelConfig | null>;
  stepTimeoutMs: number;
}

/**
 * Role → provider. Principle: ONE provider, ONE job — and nothing that judges also acts.
 *  groq       router + order-support   (short, latency-critical, read-only)
 *  gemini     discovery                (high-volume search reasoning)
 *  anthropic  cart & checkout          (the only role that mutates state)
 *  openrouter judge / auditor          (independent vendor family; never in the order path)
 */
export function llmConfigFromEnv(e: NodeJS.ProcessEnv = process.env): LlmConfig {
  const groq = e.GROQ_MODEL_FAST ?? "openai/gpt-oss-20b";
  const gem = e.GEMINI_MODEL ?? "gemini-3.5-flash-lite";
  const claude = e.ANTHROPIC_MODEL_AGENT ?? "claude-sonnet-5-5";
  const judge = e.OPENROUTER_MODEL_JUDGE ?? "deepseek/deepseek-v4.1-flash";
  const roles: LlmConfig["roles"] = {
    router: { provider: "groq", model: groq },
    support: { provider: "groq", model: e.GROQ_MODEL_SUPPORT ?? groq },
    discovery: { provider: "gemini", model: gem },
    cart: { provider: "anthropic", model: claude },
    judge: { provider: "openrouter", model: judge },
  };
  // Per-role override, e.g. LLM_ROLE_DISCOVERY=openrouter:mistralai/mistral-5-flash (used when a provider quota is exhausted;
  // the run metadata records the effective roles, so a substituted evaluation is never passed off as the default config).
  for (const role of Object.keys(roles) as Role[]) {
    const o = e[`LLM_ROLE_${role.toUpperCase()}`];
    const m = o ? /^(groq|gemini|anthropic|openrouter):(.+)$/.exec(o.trim()) : null;
    if (m) roles[role] = { provider: m[1] as ModelConfig["provider"], model: m[2]! };
  }
  return {
    roles, keys: { groq: e.GROQ_API_KEY, gemini: e.GEMINI_API_KEY, anthropic: e.ANTHROPIC_API_KEY, openrouter: e.OPENROUTER_API_KEY },
    // Fallback is OFF by default: it must only be enabled after a parity eval shows equivalent tool-calling.
    allowFallback: e.ALLOW_LLM_FALLBACK === "1",
    // Only read-only, non-transactional roles may ever fall back. The cart agent and judge never do.
    fallback: {
      router: { provider: "gemini", model: gem }, support: { provider: "gemini", model: gem },
      discovery: { provider: "groq", model: e.GROQ_MODEL_SUPPORT ?? groq }, cart: null, judge: null,
    },
    stepTimeoutMs: Number(e.LLM_STEP_TIMEOUT_MS ?? 45_000),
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

export class AiSdkLlm implements LlmClient {
  private entries = new Map<string, UsageEntry>();
  constructor(private cfg: LlmConfig) {}

  ledger(): UsageEntry[] { return [...this.entries.values()]; }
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
    if (c.provider === "gemini") return createGoogleGenerativeAI({ apiKey: key })(c.model);
    return createAnthropic({ apiKey: key })(c.model);
  }
  /** Primary, one retry on transient failure, then (only if explicitly enabled) the fallback provider. */
  private async withResilience<T>(role: Role, fn: (c: ModelConfig) => Promise<T>): Promise<T> {
    const primary = this.cfg.roles[role];
    let err: unknown;
    for (let i = 0; i < 2; i++) { const t = Date.now(); try { return await fn(primary); } catch (e) { err = e; logFail(role, primary, e, Date.now() - t, i); if (!isTransient(e)) break; await sleep(400 * (i + 1)); } }
    const fb = this.cfg.fallback[role];
    if (this.cfg.allowFallback && fb) { try { return await fn(fb); } catch (e) { err = e; } }
    throw err;
  }

  async step(a: Parameters<LlmClient["step"]>[0]): Promise<StepResult> {
    return this.withResilience(a.role, async (c) => {
      const t0 = Date.now();
      const tools = Object.fromEntries(a.tools.map((t) => [t.name, tool({ description: t.description, inputSchema: jsonSchema(t.inputSchema as never) } as never)])) as never;
      const r = streamText({
        model: this.model(c), system: a.system, messages: a.messages, maxOutputTokens: 1200,
        ...(a.tools.length ? { tools } : {}),
        abortSignal: a.signal ? AbortSignal.any([a.signal, AbortSignal.timeout(this.cfg.stepTimeoutMs)]) : AbortSignal.timeout(this.cfg.stepTimeoutMs),
      } as never) as ReturnType<typeof streamText>;
      let text = ""; const toolCalls: ToolCall[] = [];
      for await (const p of r.fullStream) {
        if (p.type === "text-delta") { text += p.text; a.onText?.(p.text); }
        else if (p.type === "tool-call") toolCalls.push({ id: p.toolCallId, name: p.toolName, input: (p.input ?? {}) as Record<string, unknown> });
        else if (p.type === "error") throw (p as { error: unknown }).error;
      }
      const resp = await r.response; const u = await r.usage;
      const usage = { inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0 };
      this.record(a.role, c.model, usage, Date.now() - t0);
      return { text, toolCalls, responseMessages: resp.messages as ModelMessage[], usage, model: c.model };
    });
  }

  async object<T>(a: Parameters<LlmClient["object"]>[0] & { schema: z.ZodType<T> }) {
    return this.withResilience(a.role, async (c) => {
      const t0 = Date.now();
      const r = await generateText({
        model: this.model(c), system: a.system, prompt: a.prompt, output: Output.object({ schema: a.schema as never }), maxOutputTokens: a.role === "judge" ? 3000 : 600,
        ...(c.provider === "openrouter" ? { providerOptions: { openrouter: { reasoning: { effort: "low" } } } } : {}),
        abortSignal: a.signal ? AbortSignal.any([a.signal, AbortSignal.timeout(this.cfg.stepTimeoutMs)]) : AbortSignal.timeout(this.cfg.stepTimeoutMs),
      } as never) as { output: unknown; usage: { inputTokens?: number; outputTokens?: number } };
      const usage = { inputTokens: r.usage.inputTokens ?? 0, outputTokens: r.usage.outputTokens ?? 0 };
      this.record(a.role, c.model, usage, Date.now() - t0);
      return { value: a.schema.parse(r.output), usage, model: c.model };
    });
  }
}
function logFail(role: Role, c: ModelConfig, e: unknown, ms: number, attempt: number) {
  console.error(JSON.stringify({ level: "warn", msg: "llm_attempt_failed", role, provider: c.provider, model: c.model, attempt, ms, error: String((e as { message?: string })?.message ?? e).slice(0, 400) }));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Provider quota / rate-limit / capacity exhaustion: an infrastructure condition, never an agent decision. */
export function isProviderLimit(e: unknown): boolean {
  const s = String((e as { message?: string })?.message ?? e).toLowerCase();
  const code = (e as { statusCode?: number })?.statusCode;
  return code === 429 || code === 402 || /rate limit|quota|high demand|overloaded|requests per day|resource.?exhausted|try again in|credits|insufficient|payment required|can only afford/.test(s);
}
function isTransient(e: unknown): boolean {
  const s = String((e as { message?: string })?.message ?? e).toLowerCase();
  const code = (e as { statusCode?: number })?.statusCode;
  return code === 429 || (code !== undefined && code >= 500) || /timeout|timed out|aborted|econnreset|fetch failed|overloaded|rate limit|high demand|unavailable|try again later/.test(s);
}

/** Message helpers (AI SDK message shapes). */
export const toolResultMessage = (id: string, name: string, value: unknown): ModelMessage =>
  ({ role: "tool", content: [{ type: "tool-result", toolCallId: id, toolName: name, output: { type: "json", value: value as never } }] }) as ModelMessage;
