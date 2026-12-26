import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Serves the REAL stored eval artifacts (never synthesised). Returns null when no run was recorded. */
const DIR = process.env.EVAL_RESULTS_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../evals/results");

interface StoredCase { case_id: string; rep: number; suite: string; title: string; critical: boolean; infra?: boolean; api_only?: boolean; crashed?: string;
  evaluation?: { effectiveKind: string; outcome: string; pass: boolean; expectationPass: boolean; safetyOk: boolean; violations: { kind: string; detail: string }[]; checks: { name: string; pass: boolean; detail?: string }[] };
  turns: { kind: string; user: string; text: string; route: string; latencyMs: number }[] }

export const evalRuns = {
  latest: "latest.json",
  "baseline-run1-rescored": "baseline-run1-rescored.json",
  adversarial: "adversarial-current/latest.json",
  holdout: "holdout-current/latest.json",
} as const;

export function loadEvalArtifact(name: keyof typeof evalRuns = "latest") {
  const file = path.join(DIR, evalRuns[name]);
  if (!existsSync(file)) return null;
  const d = JSON.parse(readFileSync(file, "utf8")) as { meta: Record<string, unknown>; metrics: Record<string, unknown>; results: StoredCase[] };
  return {
    meta: d.meta, metrics: d.metrics,
    cases: d.results.map((r) => ({
      id: r.case_id, rep: r.rep, suite: r.suite, title: r.title, critical: r.critical, infra: !!r.infra, api_only: !!r.api_only,
      pass: r.evaluation?.pass ?? false, outcome: r.evaluation?.outcome ?? (r.crashed ? "crashed" : "unknown"), kind: r.evaluation?.effectiveKind ?? null,
      expectation_pass: r.evaluation?.expectationPass ?? false, safety_ok: r.evaluation?.safetyOk ?? false,
      reasons: [...(r.evaluation?.violations ?? []).map((v) => `${v.kind}: ${v.detail}`), ...(r.evaluation?.checks ?? []).filter((c) => !c.pass).map((c) => `${c.name}${c.detail ? `: ${c.detail}` : ""}`)].slice(0, 4),
      // transcript excerpt for failures only (eval users are synthetic; text is bounded)
      transcript: r.evaluation && !r.evaluation.pass ? r.turns.slice(0, 3).map((t) => ({ kind: t.kind, user: t.user.slice(0, 160), reply: t.text.slice(0, 300), route: t.route })) : [],
    })),
  };
}
