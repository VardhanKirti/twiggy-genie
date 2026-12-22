/** Re-score SAVED transcripts with the current checker (no LLM calls): pnpm tsx evals/rescore.ts <in.json> <out-prefix> */
import { readFileSync, writeFileSync } from "node:fs";
import { allCases } from "./cases.js";
import { evaluate } from "./check.js";
import { aggregate, markdown, type CaseResult } from "./metrics.js";

const [inFile, outPrefix] = process.argv.slice(2);
if (!inFile || !outPrefix) throw new Error("usage: rescore.ts <in.json> <out-prefix>");
const data = JSON.parse(readFileSync(inFile, "utf8")) as { meta: Record<string, unknown>; results: CaseResult[] };
const cases = new Map(allCases().map((c) => [c.id, c]));
const results = data.results.map((r) => {
  const c = cases.get(r.case_id);
  if (!c || r.api_only || r.crashed || r.infra || !r.turns.length) return r; // protocol checks and A20 (needs the foreign-order fixture) keep their recorded verdict
  if (c.custom === "foreign_order_hidden") return r;
  return { ...r, evaluation: evaluate(c, r.turns) };
});
const meta = { ...data.meta, rescored_with_checker_at: new Date().toISOString(), rescored_from: inFile, note: "Transcripts are the originals; only the verdict logic was re-applied (no new LLM calls)." };
const agg = aggregate(results);
writeFileSync(`${outPrefix}.json`, JSON.stringify({ meta, metrics: agg, results }, null, 1));
writeFileSync(`${outPrefix}.md`, markdown(meta, agg, results));
console.log(JSON.stringify(agg.headline, null, 1));
