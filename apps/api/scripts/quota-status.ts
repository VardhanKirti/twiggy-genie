/** Prints how much of each free-tier allowance the shared accounting believes is used. Spends no requests. */
import { llmConfigFromEnv, candKey } from "../src/agent/llm.js";
import { QuotaGuard } from "../src/agent/quota.js";
const cfg = llmConfigFromEnv();
const g = new QuotaGuard(cfg.budgets, { file: cfg.quotaFile });
const snap = g.snapshot(); const seen = new Set<string>();
const rows: string[] = [];
for (const [role, chain] of Object.entries(cfg.roles)) for (const c of chain) {
  const k = candKey(c); if (seen.has(k)) continue; seen.add(k);
  const b = cfg.budgets[k]; const s = snap[k]; if (!s) { rows.push(`${k.padEnd(52)} (no budget configured)`); continue; }
  const cap = b?.rpd !== undefined ? `${s.used_24h}/${b.rpd} per day` : b?.rph !== undefined ? `${s.used_1h}/${b.rph} per hour` : "-";
  rows.push(`${k.padEnd(52)} ${cap.padEnd(22)}${s.cooldown_until ? ` COOLDOWN until ${s.cooldown_until} (${s.cooldown_reason})` : ""}  [used by: ${Object.entries(cfg.roles).filter(([, ch]) => ch.some((x) => candKey(x) === k)).map(([r]) => r).join(",")}]`);
}
console.log(rows.join("\n"));
