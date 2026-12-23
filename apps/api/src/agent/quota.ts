import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Client-side quota accounting for free-tier LLM providers.
 *
 * Providers enforce limits per MODEL (Groq), per ACCOUNT (OpenRouter free models), or per IP across all models (Kilo). Learning that a
 * model is exhausted by failing a user's turn is the worst way to find out, so every candidate is checked here BEFORE a call and
 * charged AFTER it. A provider's own 429 is still authoritative: it puts the candidate on cooldown for the time the provider states.
 *
 * Windows are rolling (sliding), matching how Groq reports resets ("resets in 7h40m"), not calendar days.
 */
export interface Budget {
  /** Counters are shared by every candidate with the same pool (e.g. all Kilo free models share one per-IP pool). Default: the candidate itself. */
  pool?: string;
  rpm?: number; rph?: number; rpd?: number;
  /** Tokens per minute (input + output). A single request larger than this can never succeed on the candidate. */
  tpm?: number;
}
export type Verdict = { ok: true; waitMs: number } | { ok: false; reason: "cooldown" | "rpm" | "rph" | "rpd" | "tpm" | "too_large"; retryAtMs: number };

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
interface Log { t: number; tokens: number }

export class QuotaGuard {
  private logs = new Map<string, Log[]>();
  private cooldown = new Map<string, { until: number; reason: string }>();
  private dirty = false;
  constructor(private budgets: Record<string, Budget>, private opts: { now?: () => number; file?: string | null; reserveFraction?: number } = {}) {
    if (opts.file) this.load(opts.file);
  }
  private now() { return (this.opts.now ?? Date.now)(); }
  private poolOf(key: string) { return this.budgets[key]?.pool ?? key; }
  private recent(pool: string, window: number): Log[] {
    const cut = this.now() - window; const l = this.logs.get(pool);
    return l ? l.filter((x) => x.t > cut) : [];
  }

  /**
   * Can `key` take one more request of about `estTokens` right now? `reserve` keeps a share of each DAILY allowance untouched
   * (batch evaluations use it so they can never leave the live demo with nothing).
   */
  check(key: string, estTokens: number, opts: { reserve?: boolean } = {}): Verdict {
    const b = this.budgets[key]; const now = this.now();
    const cd = this.cooldown.get(key);
    if (cd && cd.until > now) return { ok: false, reason: "cooldown", retryAtMs: cd.until };
    if (!b) return { ok: true, waitMs: 0 };
    const pool = this.poolOf(key);
    const keep = opts.reserve ? (this.opts.reserveFraction ?? 0.25) : 0;
    const need = (cap: number | undefined, window: number, reason: "rpm" | "rph" | "rpd", scale = 1): Verdict | null => {
      if (cap === undefined) return null;
      const used = this.recent(pool, window);
      const allowed = Math.max(0, Math.floor(cap * scale));
      if (used.length >= allowed) return { ok: false, reason, retryAtMs: (used[used.length - allowed]?.t ?? now) + window };
      return null;
    };
    const v = need(b.rpd, DAY, "rpd", 1 - keep) ?? need(b.rph, HOUR, "rph") ?? need(b.rpm, MIN, "rpm");
    if (v) return v;
    let waitMs = 0;
    if (b.tpm !== undefined) {
      if (estTokens > b.tpm) return { ok: false, reason: "too_large", retryAtMs: now };
      const used = this.recent(pool, MIN); let sum = used.reduce((a, x) => a + x.tokens, 0);
      if (sum + estTokens > b.tpm) {
        // Wait until enough of the minute window has aged out.
        let i = 0; while (i < used.length && sum + estTokens > b.tpm) { sum -= used[i]!.tokens; i++; }
        waitMs = Math.max(0, (used[i - 1]?.t ?? now) + MIN - now);
      }
    }
    return { ok: true, waitMs };
  }

  /** Charge a request that reached the provider (successful or not: a 4xx/5xx still counts against most providers' request caps). */
  record(key: string, tokens: number): void {
    const pool = this.poolOf(key); const l = this.logs.get(pool) ?? [];
    l.push({ t: this.now(), tokens: Math.max(0, Math.round(tokens)) });
    this.logs.set(pool, l.filter((x) => x.t > this.now() - DAY));
    this.dirty = true; this.flush();
  }
  /** The provider told us to stop: believe it. */
  penalize(key: string, untilMs: number, reason: string): void {
    this.cooldown.set(key, { until: untilMs, reason });
    this.dirty = true; this.flush();
  }
  /**
   * The provider reported how many requests it will still accept in the daily window (Groq: x-ratelimit-remaining-requests).
   * That is the truth, including usage from before this process started or from other clients, so raise our count to match it.
   */
  observeRemainingDaily(key: string, remaining: number): void {
    const b = this.budgets[key]; if (b?.rpd === undefined || !Number.isFinite(remaining) || remaining < 0) return;
    const pool = this.poolOf(key); const used = this.recent(pool, DAY).length; const target = b.rpd - remaining;
    if (target > used) {
      const l = this.logs.get(pool) ?? [];
      for (let i = 0; i < target - used; i++) l.push({ t: this.now() - 1, tokens: 0 });
      l.sort((x, y) => x.t - y.t); this.logs.set(pool, l); this.dirty = true; this.flush();
    }
  }
  /** Forget a cooldown (used by the role battery so one bad answer cannot hide the rest of a model's results). */
  clearCooldown(key?: string): void { if (key) this.cooldown.delete(key); else this.cooldown.clear(); this.dirty = true; this.flush(); }
  /** Used by tests and the status endpoint: remaining daily requests for a candidate (null when no daily cap is configured). */
  remainingDaily(key: string): number | null {
    const b = this.budgets[key]; if (b?.rpd === undefined) return null;
    return Math.max(0, b.rpd - this.recent(this.poolOf(key), DAY).length);
  }
  snapshot() {
    const out: Record<string, { used_1h: number; used_24h: number; cooldown_until: string | null; cooldown_reason: string | null }> = {};
    for (const key of Object.keys(this.budgets)) {
      const pool = this.poolOf(key); const cd = this.cooldown.get(key);
      out[key] = { used_1h: this.recent(pool, HOUR).length, used_24h: this.recent(pool, DAY).length, cooldown_until: cd && cd.until > this.now() ? new Date(cd.until).toISOString() : null, cooldown_reason: cd && cd.until > this.now() ? cd.reason : null };
    }
    return out;
  }

  // ---- persistence (so a restart or a second process does not forget what today's usage already was) ----
  private load(file: string) {
    try {
      if (!existsSync(file)) return;
      const d = JSON.parse(readFileSync(file, "utf8")) as { logs?: Record<string, Log[]>; cooldown?: Record<string, { until: number; reason: string }> };
      const cut = this.now() - DAY;
      for (const [k, v] of Object.entries(d.logs ?? {})) if (Array.isArray(v)) this.logs.set(k, v.filter((x) => x && typeof x.t === "number" && x.t > cut));
      for (const [k, v] of Object.entries(d.cooldown ?? {})) if (v && v.until > this.now()) this.cooldown.set(k, v);
    } catch { /* a corrupt quota file must never take the agent down; start clean */ }
  }
  private flush() {
    const file = this.opts.file; if (!file || !this.dirty) return;
    try {
      // Merge with what another process may have written since we loaded (union by timestamp), then replace atomically.
      let disk: { logs?: Record<string, Log[]> } = {};
      try { disk = JSON.parse(readFileSync(file, "utf8")); } catch { /* none yet */ }
      const merged: Record<string, Log[]> = {}; const cut = this.now() - DAY;
      for (const pool of new Set([...this.logs.keys(), ...Object.keys(disk.logs ?? {})])) {
        const seen = new Map<number, Log>();
        for (const x of [...(disk.logs?.[pool] ?? []), ...(this.logs.get(pool) ?? [])]) if (x && x.t > cut) seen.set(x.t, x);
        merged[pool] = [...seen.values()].sort((a, b) => a.t - b.t); this.logs.set(pool, merged[pool]!);
      }
      mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ logs: merged, cooldown: Object.fromEntries(this.cooldown) }));
      renameSync(tmp, file); this.dirty = false;
    } catch { /* accounting is best-effort; never fail a user turn because the disk is read-only */ }
  }
}
