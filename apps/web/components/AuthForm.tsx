"use client";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ALLERGENS, ApiError, CITIES, DIETS, allergenLabel, api } from "@/lib/api";
import { qk } from "@/lib/hooks";
import { Button, Chip, Notice } from "./ui";

const field = "mt-1 min-h-11 w-full rounded-xl border border-line bg-paper px-3 text-base";

/** Resolve it the way the browser will (which strips tabs and treats "\\" as "/"), then insist it stayed on this site. */
function sameSitePath(wanted: string): string {
  const base = "http://same.invalid";
  try {
    const u = new URL(wanted || "/", base);
    const path = u.pathname + u.search + u.hash;
    return u.origin === base && !path.startsWith("//") ? path : "/";
  } catch { return "/"; }
}

export default function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter(); const qc = useQueryClient(); const sp = useSearchParams();
  const wanted = sp.get("next") ?? "";
  const next = sameSitePath(wanted);
  const keepNext = next === "/" ? "" : `?next=${encodeURIComponent(next)}`;
  const [err, setErr] = useState<ApiError | null>(null); const [busy, setBusy] = useState(false);
  const [diet, setDiet] = useState<string>("veg"); const [allergens, setAllergens] = useState<string[]>([]); const [other, setOther] = useState("");

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setErr(null); setBusy(true);
    const f = new FormData(e.currentTarget);
    try {
      if (mode === "login") await api.post("/api/auth/login", { email: f.get("email"), password: f.get("password") });
      else {
        const budget = String(f.get("budget") ?? "").trim();
        const extra = other.split(",").map((s) => s.trim()).filter(Boolean);
        await api.post("/api/auth/signup", {
          email: f.get("email"), password: f.get("password"), name: f.get("name"),
          profile: { diet, allergens: [...allergens, ...extra], city: f.get("city"), ...(String(f.get("address") ?? "").trim() ? { address_line: String(f.get("address")).trim() } : {}), ...(budget ? { default_budget: Number(budget) } : {}) },
        });
      }
      await qc.invalidateQueries({ queryKey: qk.me }); router.push(next); router.refresh();
    } catch (x) { setErr(x as ApiError); } finally { setBusy(false); }
  };

  return (
    <div className="mx-auto max-w-xl">
      <h1 className="text-3xl font-extrabold">{mode === "login" ? "Welcome back" : "Create your account"}</h1>
      <p className="mt-1 text-muted">{mode === "login" ? "Log in to keep ordering safely." : "Tell us how you eat once. We enforce it on every order."}</p>
      <form onSubmit={submit} className="mt-6 space-y-5 rounded-card border border-line bg-paper p-6 shadow-card" noValidate={false}>
        {err && <Notice tone="error" title={err.code === "UNAUTHENTICATED" ? "Wrong email or password" : "Please check the form"}>{err.code === "UNAUTHENTICATED" ? "Double-check your details and try again." : err.message}</Notice>}
        {mode === "signup" && <label className="block text-sm font-semibold">Name<input name="name" required maxLength={80} autoComplete="name" className={field} /></label>}
        <label className="block text-sm font-semibold">Email<input name="email" type="email" required autoComplete="email" className={field} /></label>
        <label className="block text-sm font-semibold">Password{mode === "signup" && <span className="font-normal text-muted"> (8+ characters)</span>}
          <input name="password" type="password" required minLength={mode === "signup" ? 8 : 1} autoComplete={mode === "signup" ? "new-password" : "current-password"} className={field} /></label>

        {mode === "signup" && (
          <>
            <fieldset><legend className="text-sm font-semibold">How do you eat?</legend>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {DIETS.map((d) => (
                  <label key={d.id} className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-line p-3 has-[:checked]:border-leaf has-[:checked]:bg-sage/70 has-[:focus-visible]:outline has-[:focus-visible]:outline-[3px] has-[:focus-visible]:outline-sky">
                    <input type="radio" name="diet" value={d.id} checked={diet === d.id} onChange={() => setDiet(d.id)} className="mt-1 accent-[#1f6b45]" />
                    <span><span className="block text-sm font-semibold">{d.label}</span><span className="text-xs text-muted">{d.hint}</span></span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset><legend className="text-sm font-semibold">Allergies <span className="font-normal text-muted">(we will never show these dishes)</span></legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {ALLERGENS.map((a) => <Chip key={a} active={allergens.includes(a)} onClick={() => setAllergens((c) => c.includes(a) ? c.filter((x) => x !== a) : [...c, a])}>{allergenLabel(a)}</Chip>)}
              </div>
              <label className="mt-3 block text-sm font-medium text-muted">Something else? <span className="text-xs">comma separated, e.g. “prawns, almonds”</span>
                <input value={other} onChange={(e) => setOther(e.target.value)} className={field} maxLength={120} /></label>
            </fieldset>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm font-semibold">City<select name="city" required defaultValue="Bengaluru" className={field}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
              <label className="block text-sm font-semibold">Usual budget (₹) <span className="font-normal text-muted">optional</span><input name="budget" inputMode="numeric" pattern="[0-9]*" className={field} placeholder="e.g. 500" /></label>
            </div>
            <label className="block text-sm font-semibold">Delivery address <span className="font-normal text-muted">optional</span><input name="address" maxLength={200} className={field} placeholder="Defaults to your city centre" /></label>
          </>
        )}
        <Button type="submit" className="w-full" loading={busy}>{mode === "login" ? "Log in" : "Create account"}</Button>
        <p className="text-center text-sm text-muted">{mode === "login" ? <>New here? <Link className="font-semibold text-leaf underline" href={`/signup${keepNext}`}>Create an account</Link></> : <>Already have an account? <Link className="font-semibold text-leaf underline" href={`/login${keepNext}`}>Log in</Link></>}</p>
      </form>
    </div>
  );
}
