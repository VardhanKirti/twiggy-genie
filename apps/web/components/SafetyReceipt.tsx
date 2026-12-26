import { CheckCircle2, ShieldCheck, XCircle } from "lucide-react";
import { allergenLabel, DIETS, type Preview } from "@/lib/api";
import { inr } from "@/lib/format";

/** Order Safety Receipt. Every line is rendered from the backend's receipt, never from generated prose. */
export default function SafetyReceipt({ receipt, total }: { receipt: Preview["safety_receipt"]; total: number }) {
  const diet = DIETS.find((d) => d.id === receipt.diet.required)?.label ?? receipt.diet.required;
  const rows: { ok: boolean; title: string; detail: string }[] = [
    { ok: receipt.diet.pass, title: "Diet check", detail: `Every dish matches ${diet}.` },
    { ok: receipt.allergens.pass, title: "Allergen check", detail: [receipt.allergens.avoiding.length ? `None of the dishes list ${receipt.allergens.avoiding.map(allergenLabel).join(", ")}.` : "", receipt.allergens.note].filter(Boolean).join(" ") || "You listed no allergens." },
    ...(receipt.delivery_time ? [{ ok: receipt.delivery_time.pass, title: "Delivery time", detail: `About ${receipt.delivery_time.estimated_minutes} min within your ${receipt.delivery_time.max_minutes}-minute limit (simulated).` }] : []),
    { ok: receipt.restaurant_open.pass, title: "Restaurant open", detail: "Accepting orders right now." },
    { ok: receipt.price_verified.pass, title: "Prices verified", detail: `Re-read from the ${receipt.price_verified.source} just now; total ${inr(total)}.` },
    ...(receipt.budget.per_dish_cap_inr == null ? [] : [{ ok: receipt.budget.pass, title: "Per-dish limit", detail: `Every dish is within ${inr(receipt.budget.per_dish_cap_inr)}.` }]),
    { ok: receipt.budget.pass, title: "Budget", detail: receipt.budget.request_cap_inr != null ? `Within your ${inr(receipt.budget.request_cap_inr)} limit.` : receipt.budget.default_budget_inr != null ? (receipt.budget.default_budget_exceeded ? `Above your usual ${inr(receipt.budget.default_budget_inr)} budget: needs your OK.` : `Within your usual ${inr(receipt.budget.default_budget_inr)} budget.`) : "No budget set." },
  ];
  return (
    <section aria-labelledby="receipt-h" className="rounded-card border border-leaf/30 bg-sage/50 p-5">
      <h3 id="receipt-h" className="flex items-center gap-2 text-lg font-bold"><ShieldCheck className="size-5 text-leaf" aria-hidden />Order Safety Receipt</h3>
      <ul className="mt-3 space-y-2.5">
        {rows.map((r) => (
          <li key={r.title} className="flex items-start gap-2.5">
            {r.ok ? <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-leaf" aria-label="Passed" /> : <XCircle className="mt-0.5 size-5 shrink-0 text-chili" aria-label="Failed" />}
            <div><p className="text-sm font-semibold">{r.title}</p><p className="text-sm text-muted">{r.detail}</p></div>
          </li>
        ))}
      </ul>
      {receipt.allergens.unrecognised.length > 0 && <p className="mt-3 text-sm text-chili">Unrecognised allergen names were treated strictly: {receipt.allergens.unrecognised.join(", ")}.</p>}
      <p className="mt-4 border-t border-leaf/20 pt-3 text-xs text-muted">{receipt.disclaimer}</p>
    </section>
  );
}
