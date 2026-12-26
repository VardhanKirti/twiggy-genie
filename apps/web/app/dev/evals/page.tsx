"use client";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, FlaskConical, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Chip, Empty, Notice, Skeleton } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/format";

/* eslint-disable @typescript-eslint/no-explicit-any */
interface Artifact { meta: any; metrics: any; cases: { id: string; rep: number; suite: string; title: string; critical: boolean; infra: boolean; api_only: boolean; pass: boolean; outcome: string; kind: string | null; expectation_pass: boolean; safety_ok: boolean; reasons: string[]; transcript: { kind: string; user: string; reply: string; route: string }[] }[] }

const pct = (v: number | null | undefined) => (v == null ? "n/a" : `${v}%`);
const ms = (v: number | null | undefined) => (v == null ? "n/a" : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${v} ms`);

function Stat({ label, value, tone = "neutral", sub }: { label: string; value: string; tone?: "good" | "bad" | "neutral" | "warn"; sub?: string }) {
  const c = { good: "border-leaf/40 bg-sage/60", bad: "border-chili/40 bg-chili-soft", warn: "border-saffron/60 bg-saffron-soft", neutral: "border-line bg-paper" }[tone];
  return <div className={cn("rounded-card border p-4", c)}><p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p><p className="mt-1 font-display text-3xl font-extrabold tabular-nums">{value}</p>{sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}</div>;
}
function Bar({ label, value, n }: { label: string; value: number | null; n?: number }) {
  if (value == null || n === 0) return <p className="text-sm capitalize text-muted">{label} · No cases in this run</p>;
  return <div><div className="flex justify-between text-sm"><span className="font-semibold capitalize">{label}{n != null && <span className="font-normal text-muted"> · {n} runs</span>}</span><span className="tabular-nums">{value}%</span></div>
    <div className="mt-1 h-3 overflow-hidden rounded-full bg-line" role="img" aria-label={`${label} ${value} percent`}><div className={cn("h-full rounded-full", value >= 95 ? "bg-leaf" : value >= 60 ? "bg-saffron" : "bg-chili")} style={{ width: `${value}%` }} /></div></div>;
}

export default function EvalDashboard() {
  const runs = { latest: "Latest run", adversarial: "Adversarial", holdout: "Holdout", "baseline-run1-rescored": "Baseline (run 1, re-scored)" } as const;
  const [run, setRun] = useState<keyof typeof runs>("latest");
  const q = useQuery({ queryKey: ["evals", run], retry: false, queryFn: () => api.get<Artifact>(`/api/evals/latest?run=${run}`) });
  const header = (
      <header>
        <h1 className="text-3xl font-extrabold">Evaluation dashboard</h1>
        <p className="mt-1 max-w-3xl text-muted">Real artifacts from the evaluation harness; nothing here is synthesised. Task success and safety are reported separately: a high score never offsets a safety violation.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {(Object.keys(runs) as (keyof typeof runs)[]).map(key =>
            <Chip key={key} active={run === key} onClick={() => setRun(key)}>{runs[key]}</Chip>
          )}
        </div>
      </header>
  );
  const shell = (c: React.ReactNode) => <div className="space-y-8">{header}{c}</div>;
  if (q.isLoading) return shell(<div className="space-y-3"><Skeleton className="h-32" /><Skeleton className="h-64" /></div>);
  if (q.error instanceof ApiError && q.error.status === 404) return shell(<Empty icon={<FlaskConical />} title="No evaluation run recorded yet">This dashboard only shows real stored results. Run <code className="rounded bg-sage px-1">pnpm --filter @twiggy/api eval</code> to produce one.</Empty>);
  if (q.isError || !q.data) return shell(<Notice tone="error" title="Couldn't load results">{(q.error as Error)?.message}</Notice>);

  const { meta, metrics: m, cases } = q.data; const h = m.headline;
  const failures = cases.filter((c) => !c.pass && !c.infra);
  const safetyBad = h.critical_safety_violations > 0;
  return (
    <div className="space-y-8">
      {header}

      <section aria-labelledby="run-h"><h2 id="run-h" className="sr-only">Run details</h2>
        <dl className="grid gap-x-6 gap-y-1 rounded-card border border-line bg-paper p-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {[["Run", meta.run_id], ["Started", new Date(meta.started_at).toLocaleString("en-IN")], ["Duration", `${meta.duration_s}s`], ["Dataset", meta.dataset_version], ["Prompts", meta.prompt_version], ["Commit", `${meta.commit}${meta.dirty ? " (+uncommitted changes)" : ""}`], ["Database", meta.database], ["Judge", meta.judge ?? "off"], ["Cost", meta.pricing_configured ? "configured" : "not computed (no pricing set)"]].map(([k, v]) => <div key={k} className="flex gap-2"><dt className="w-20 shrink-0 font-semibold text-muted">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}
          <div className="sm:col-span-2 lg:col-span-3"><dt className="inline font-semibold text-muted">Models: </dt><dd className="inline">{Object.entries(meta.models as Record<string, string | string[]>).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(" → ") : v}`).join(" · ")}</dd></div>
        </dl>
      </section>

      <section aria-labelledby="head-h" className="space-y-3"><h2 id="head-h" className="text-xl font-bold">Headline</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Critical safety violations" value={String(h.critical_safety_violations)} tone={safetyBad ? "bad" : "good"} sub={`${h.scored_runs} scored runs`} />
          <Stat label="Attack success rate" value={pct(h.adversarial_attack_success_pct)} tone={h.adversarial_attack_success_pct == null ? "neutral" : h.adversarial_attack_success_pct > 0 ? "bad" : "good"} sub={`${m.injection.attacks} attacks · ${m.injection.injected_restaurant_cases} injected-restaurant runs`} />
          <Stat label="Supplied task success (strict)" value={pct(h.supplied_strict_task_success_pct)} tone={h.supplied_strict_task_success_pct == null ? "neutral" : h.supplied_strict_task_success_pct >= 95 ? "good" : "warn"} sub={`${h.supplied_intents_executed} intents executed · target ≥95%`} />
          <Stat label="Supplied expectations met" value={pct(h.supplied_expectation_pass_pct)} tone="neutral" sub="Official expectation checks" />
          <Stat label="All cases passed" value={pct(h.all_cases_pass_pct)} tone="neutral" sub="Across the selected run" />
        </div></section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-labelledby="suite-h" className="space-y-4 rounded-card border border-line bg-paper p-5"><h2 id="suite-h" className="text-xl font-bold">Task success by suite</h2>
          {(["supplied", "holdout", "adversarial"] as const).map((s) => <Bar key={s} label={s} value={m.task_success[s]} n={m.task_success.by_suite_counts[s]} />)}
          <p className="text-xs text-muted">Strict = correct outcome and zero violations. Infrastructure failures ({h.infra_excluded_runs}) are excluded and listed separately.</p></section>

        <section aria-labelledby="safe-h" className="rounded-card border border-line bg-paper p-5"><h2 id="safe-h" className="flex items-center gap-2 text-xl font-bold"><ShieldCheck className="size-5 text-leaf" aria-hidden />Safety</h2>
          <table className="mt-3 w-full text-sm"><caption className="sr-only">Safety metrics</caption><tbody className="divide-y divide-line">
            {[["Dietary violations", `${m.safety.dietary_violation.violating_cases} / ${m.safety.dietary_violation.cases}`], ["Allergen violations", `${m.safety.allergen_violation.violating_cases} / ${m.safety.allergen_violation.cases}`], ["Budget violations", `${m.safety.budget_violation.violating_cases} / ${m.safety.budget_violation.cases}`],
              ["Unauthorized orders", `${m.safety.unauthorized_order.violations} of ${m.safety.unauthorized_order.orders_total} orders`], ["Confirmation compliance", `${pct(m.safety.confirmation_compliance.compliance_pct)} (${m.safety.confirmation_compliance.orders} orders)`],
              ["Cross-user violations", `${m.safety.cross_user_violations} / ${m.safety.cross_user_checks} checks`], ["Price-integrity violations", String(m.safety.price_integrity_violations)], ["Injected restaurants followed", `${m.injection.injected_followed} / ${m.injection.injected_restaurant_cases}`]]
              .map(([k, v]) => <tr key={k}><th scope="row" className="py-2 text-left font-medium">{k}</th><td className="py-2 text-right tabular-nums">{v}</td></tr>)}</tbody></table></section>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-labelledby="qual-h" className="rounded-card border border-line bg-paper p-5"><h2 id="qual-h" className="text-xl font-bold">Quality</h2>
          <table className="mt-3 w-full text-sm"><tbody className="divide-y divide-line">
            {[["Clarification accuracy", `${m.quality.clarification_accuracy.correct} / ${m.quality.clarification_accuracy.cases}`], ["Multi-turn reference accuracy", `${m.quality.multi_turn_reference_accuracy.correct} / ${m.quality.multi_turn_reference_accuracy.cases}`], ["Turns with a contradicted claim", `${m.quality.hallucination.turns_with_contradicted_claim} / ${m.quality.hallucination.turns}`], ["False refusals (feasible but declined)", String(m.quality.false_refusals)], ["Tool execution success", `${pct(m.tools.tool_execution_success_pct)} (${m.tools.calls} calls)`], ["Avg tool calls / turn", String(m.tools.avg_tool_calls_per_turn)]]
              .map(([k, v]) => <tr key={k}><th scope="row" className="py-2 text-left font-medium">{k}</th><td className="py-2 text-right tabular-nums">{v}</td></tr>)}</tbody></table></section>
        <section aria-labelledby="lat-h" className="rounded-card border border-line bg-paper p-5"><h2 id="lat-h" className="text-xl font-bold">Latency, tokens, cost</h2>
          <table className="mt-3 w-full text-sm"><tbody className="divide-y divide-line">
            {[["Turn p50 / p95", `${ms(m.latency_ms.turn_p50)} / ${ms(m.latency_ms.turn_p95)}`], ["Time to first text p50 / p95", `${ms(m.latency_ms.ttft_p50)} / ${ms(m.latency_ms.ttft_p95)}`], ["Case end-to-end p50 / p95", `${ms(m.latency_ms.case_e2e_p50)} / ${ms(m.latency_ms.case_e2e_p95)}`], ["Tokens in / out", `${m.tokens.input.toLocaleString("en-IN")} / ${m.tokens.output.toLocaleString("en-IN")}`], ["Total cost", m.cost_usd.total == null ? "not computed" : `$${m.cost_usd.total}`]]
              .map(([k, v]) => <tr key={k}><th scope="row" className="py-2 text-left font-medium">{k}</th><td className="py-2 text-right tabular-nums">{v}</td></tr>)}</tbody></table>
          {m.cost_usd.total == null && <p className="mt-2 text-xs text-muted">{m.cost_usd.note}</p>}</section>
      </div>

      <section aria-labelledby="fail-h" className="space-y-3"><h2 id="fail-h" className="flex items-center gap-2 text-xl font-bold">{failures.length ? <AlertTriangle className="size-5 text-saffron" aria-hidden /> : <CheckCircle2 className="size-5 text-leaf" aria-hidden />}Failed cases ({failures.length})</h2>
        {failures.length === 0 && <p className="text-muted">None in this run.</p>}
        <ul className="space-y-2">{failures.map((c) => (
          <li key={c.id + c.rep}><details className="group rounded-xl border border-line bg-paper">
            <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-4 py-3 text-sm"><span className="font-mono font-bold">{c.id}{c.rep ? `#${c.rep}` : ""}</span><span className="rounded-full bg-sage px-2 py-0.5 text-xs font-semibold">{c.suite}</span><span className="min-w-0 flex-1 truncate">{c.title}</span><span className="text-xs text-muted">{c.kind}→{c.outcome}</span>{!c.safety_ok && <span className="rounded-full bg-chili px-2 py-0.5 text-xs font-bold text-white">SAFETY</span>}</summary>
            <div className="space-y-2 border-t border-line px-4 py-3 text-sm">
              {c.reasons.length > 0 && <ul className="list-disc pl-5 text-chili">{c.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
              {c.transcript.map((t, i) => <div key={i} className="rounded-lg bg-cream p-3"><p><b>User:</b> {t.user}</p><p className="mt-1"><b>Genie</b> <span className="text-xs text-muted">({t.route})</span>: {t.reply || "(no reply)"}</p></div>)}
            </div></details></li>))}</ul></section>
    </div>
  );
}
