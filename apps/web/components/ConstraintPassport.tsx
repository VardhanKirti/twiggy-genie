"use client";
import { useId } from "react";
import { Lock, RotateCcw, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { allergenLabel, DIETS, type Profile } from "@/lib/api";
import { prefsActive, type OrderingPrefs } from "@/lib/hooks";
import { Chip } from "./ui";

/** Constraint Passport: persistent SAFETY rules (locked, server-enforced) are visually separate from temporary ORDERING preferences (editable here). */
export default function ConstraintPassport({ profile, prefs, onChange, onReset, summary }: {
  profile: Profile; prefs: OrderingPrefs; onChange: (p: Partial<OrderingPrefs>) => void; onReset: () => void;
  summary?: { eligible: number; filteredOut: Record<string, number> } | undefined;
}) {
  const hid = useId();
  const diet = DIETS.find((d) => d.id === profile.diet);
  const num = (v: string) => (v === "" ? null : Number(v));
  const field = "min-h-11 w-full rounded-xl border border-line bg-paper px-3 text-sm";
  return (
    <section aria-labelledby={hid} className="rounded-card border border-line bg-paper p-5 shadow-card">
      <div className="flex items-center justify-between gap-2">
        <h2 id={hid} className="text-lg font-bold">Constraint Passport</h2>
        <Link href="/profile" className="-my-2 inline-flex min-h-11 items-center px-3 text-sm font-semibold text-leaf underline-offset-2 hover:underline">Edit</Link>
      </div>

      <div className="mt-3 rounded-xl bg-sage/70 p-3.5">
        <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-leaf-dark"><Lock className="size-3.5" aria-hidden />Safety rules · always enforced</p>
        <ul className="mt-2 flex flex-wrap gap-1.5">
          <li><Chip active>{diet?.label ?? profile.diet}</Chip></li>
          {profile.allergens_canonical.length === 0 && <li><Chip>No allergens listed</Chip></li>}
          {profile.allergens_canonical.map((a) => <li key={a}><Chip className="border-chili/40 bg-chili-soft text-ink">No {allergenLabel(a)}</Chip></li>)}
          <li><Chip>{profile.city}</Chip></li>
          {profile.default_budget_inr != null && <li><Chip>Budget ₹{profile.default_budget_inr}</Chip></li>}
        </ul>
        {profile.unrecognised_allergens.length > 0 && <p className="mt-2 text-xs text-chili">Unrecognised allergens ({profile.unrecognised_allergens.join(", ")}): the system will refuse dishes it can't verify.</p>}
        {summary && (
          <p className="mt-2 text-xs text-muted">
            {summary.eligible} eligible dish{summary.eligible === 1 ? "" : "es"} here.
            {Object.entries(summary.filteredOut).filter(([, n]) => n > 0).map(([k, n]) => ` ${n} hidden by ${k.replace(/_/g, " ")}.`).join("")}
          </p>
        )}
      </div>

      <div className="mt-4">
        <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted"><SlidersHorizontal className="size-3.5" aria-hidden />Tonight's preferences · just for this session</p>
        <div className="mt-2 grid grid-cols-2 gap-2.5">
          <label className="text-xs font-medium text-muted">Max price per dish (₹)
            <input inputMode="numeric" className={field} value={prefs.maxPrice ?? ""} placeholder="Any" onChange={(e) => onChange({ maxPrice: num(e.target.value) })} /></label>
          <label className="text-xs font-medium text-muted">Arrives within (min)
            <input inputMode="numeric" className={field} value={prefs.maxEta ?? ""} placeholder="Any" onChange={(e) => onChange({ maxEta: num(e.target.value) })} /></label>
          <label className="text-xs font-medium text-muted">Min rating
            <select className={field} value={prefs.minRating ?? ""} onChange={(e) => onChange({ minRating: num(e.target.value) })}><option value="">Any</option>{[3, 3.5, 4, 4.5].map((r) => <option key={r} value={r}>{r}+</option>)}</select></label>
          <label className="text-xs font-medium text-muted">Max spice
            <select className={field} value={prefs.maxSpice ?? ""} onChange={(e) => onChange({ maxSpice: num(e.target.value) })}><option value="">Any</option><option value="0">Mild only</option>{[1, 2, 3, 4].map((s) => <option key={s} value={s}>Up to {s}</option>)}</select></label>
        </div>
        {prefsActive(prefs) && <button type="button" onClick={onReset} className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-leaf underline-offset-2 hover:underline"><RotateCcw className="size-3.5" aria-hidden />Clear preferences</button>}
      </div>
    </section>
  );
}
