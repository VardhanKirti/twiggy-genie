"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Lock, LogOut, Plug, RotateCcw, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Button, Chip, Empty, Notice, Skeleton } from "@/components/ui";
import { ALLERGENS, CITIES, CUISINES, DIETS, allergenLabel, api, type Preferences, type Profile } from "@/lib/api";
import { qk, useMe, usePreferences } from "@/lib/hooks";
import { inr } from "@/lib/format";

const field = "mt-1 min-h-11 w-full rounded-xl border border-line bg-paper px-3 text-base";
const toggle = (arr: string[], v: string) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

function SafetyForm({ profile, onSaved }: { profile: Profile; onSaved: () => void }) {
  const qc = useQueryClient();
  const [diet, setDiet] = useState(profile.diet);
  const known = profile.allergens.filter((a) => (ALLERGENS as readonly string[]).includes(a));
  const [allergens, setAllergens] = useState<string[]>(known);
  const [other, setOther] = useState(profile.allergens.filter((a) => !known.includes(a)).join(", "));
  const save = useMutation({
    mutationFn: (b: Record<string, unknown>) => api.patch<Profile>("/api/profile", b),
    onSuccess: async () => { onSaved(); await qc.invalidateQueries({ queryKey: qk.me }); await qc.invalidateQueries({ queryKey: qk.cart }); qc.removeQueries({ queryKey: ["menu"] }); qc.removeQueries({ queryKey: ["dish-search"] }); qc.removeQueries({ queryKey: ["meals"] }); qc.removeQueries({ queryKey: qk.now }); },
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const f = new FormData(e.currentTarget); const budget = String(f.get("budget") ?? "").trim(); const addr = String(f.get("address") ?? "").trim();
    save.mutate({ diet, allergens: [...allergens, ...other.split(",").map((s) => s.trim()).filter(Boolean)], city: f.get("city"), default_budget: budget ? Number(budget) : null, ...(addr ? { address_line: addr } : {}) });
  };
  return (
    <form onSubmit={submit} className="space-y-5 rounded-card border border-line bg-paper p-6 shadow-card">
      <div><h2 className="flex items-center gap-2 text-xl font-bold"><Lock className="size-5 text-leaf" aria-hidden />Safety rules</h2><p className="text-sm text-muted">Enforced by the server on every cart change, preview and order. Nobody, including Genie, can weaken them.</p></div>
      {save.isError && <Notice tone="error" title="Couldn't save">{(save.error as Error).message}</Notice>}
      <fieldset><legend className="text-sm font-semibold">Diet</legend>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">{DIETS.map((d) => (
          <label key={d.id} className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-line p-3 has-[:checked]:border-leaf has-[:checked]:bg-sage/70 has-[:focus-visible]:outline has-[:focus-visible]:outline-[3px] has-[:focus-visible]:outline-sky">
            <input type="radio" name="diet" checked={diet === d.id} onChange={() => setDiet(d.id)} className="mt-1 accent-[#1f6b45]" /><span><span className="block text-sm font-semibold">{d.label}</span><span className="text-xs text-muted">{d.hint}</span></span></label>))}</div></fieldset>
      <fieldset><legend className="text-sm font-semibold">Allergies</legend>
        <div className="mt-2 flex flex-wrap gap-2">{ALLERGENS.map((a) => <Chip key={a} active={allergens.includes(a)} onClick={() => setAllergens(toggle(allergens, a))}>{allergenLabel(a)}</Chip>)}</div>
        <label className="mt-3 block text-sm font-medium text-muted">Others (comma separated)<input value={other} onChange={(e) => setOther(e.target.value)} className={field} maxLength={120} /></label>
        {profile.unrecognised_allergens.length > 0 && <p className="mt-2 text-xs text-chili">We don't recognise: {profile.unrecognised_allergens.join(", ")}. Dishes will be refused when safety can't be verified.</p>}</fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-semibold">City<select name="city" defaultValue={profile.city} className={field}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label className="block text-sm font-semibold">Usual budget (₹)<input name="budget" inputMode="numeric" pattern="[0-9]*" defaultValue={profile.default_budget_inr ?? ""} className={field} placeholder="No limit" /></label>
      </div>
      <label className="block text-sm font-semibold">Delivery address<input name="address" defaultValue={profile.address} maxLength={200} className={field} /></label>
      <Button type="submit" loading={save.isPending}>Save safety rules</Button>
    </form>
  );
}

interface Connection { id: string; app: string; returns_to: string; connected_at: string }

function ConnectedApps() {
  const qc = useQueryClient(); const key = ["connections"];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ connections: Connection[] }>("/api/oauth/connections") });
  const drop = useMutation({ mutationFn: (id: string) => api.del(`/api/oauth/connections/${encodeURIComponent(id)}`), onSuccess: () => qc.invalidateQueries({ queryKey: key }) });
  return (
    <section className="space-y-3 rounded-card border border-line bg-paper p-6 shadow-card" aria-labelledby="apps-h">
      <div><h2 id="apps-h" className="flex items-center gap-2 text-xl font-bold"><Plug className="size-5 text-leaf" aria-hidden />Connected apps</h2><p className="text-sm text-muted">Assistants you allowed to order for you. Disconnecting stops them at once.</p></div>
      {drop.isError && <Notice tone="error" title="Couldn't disconnect">{(drop.error as Error).message}</Notice>}
      {!q.data ? <Skeleton className="h-12" /> : q.data.connections.length === 0 ? <p className="text-sm text-muted">No apps are connected.</p>
        : <ul className="divide-y divide-line">{q.data.connections.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-3 py-2 text-sm"><span><span className="font-semibold">{c.app}</span> <span className="text-muted">· {c.returns_to} · since {new Date(c.connected_at).toLocaleDateString()}</span></span>
              <Button variant="secondary" loading={drop.isPending && drop.variables === c.id} onClick={() => drop.mutate(c.id)}>Disconnect</Button></li>))}</ul>}
    </section>
  );
}

function PreferencesCard({ prefs }: { prefs: Preferences }) {
  const qc = useQueryClient();
  const upd = useMutation({ mutationFn: (b: Record<string, unknown>) => api.patch<Preferences>("/api/preferences", b), onSuccess: (d) => { qc.setQueryData(qk.prefs, d); qc.removeQueries({ queryKey: ["meals"] }); qc.removeQueries({ queryKey: qk.now }); } });
  const reset = useMutation({ mutationFn: () => api.del<Preferences>("/api/preferences"), onSuccess: (d) => qc.setQueryData(qk.prefs, d) });
  const fav = prefs.explicit.favorite_cuisines; const inf = prefs.inferred;
  return (
    <section className="space-y-5 rounded-card border border-line bg-paper p-6 shadow-card" aria-labelledby="pref-h">
      <div><h2 id="pref-h" className="flex items-center gap-2 text-xl font-bold"><Sparkles className="size-5 text-saffron" aria-hidden />Taste preferences</h2><p className="text-sm text-muted">{prefs.safety_note}</p></div>
      <fieldset><legend className="text-sm font-semibold">Cuisines you love</legend>
        <div className="mt-2 flex flex-wrap gap-2">{CUISINES.map((c) => <Chip key={c} active={fav.includes(c)} onClick={() => upd.mutate({ favorite_cuisines: toggle(fav, c) })}>{c}</Chip>)}</div></fieldset>
      <label className="block max-w-xs text-sm font-semibold">Spice you enjoy
        <select className={field} value={prefs.explicit.spice_preference ?? ""} onChange={(e) => upd.mutate({ spice_preference: e.target.value === "" ? null : Number(e.target.value) })}>
          <option value="">No preference</option><option value="0">Mild</option><option value="1">1 · gentle</option><option value="2">2 · medium</option><option value="3">3 · hot</option><option value="4">4 · very hot</option><option value="5">5 · fiery</option></select></label>

      <div className="rounded-xl bg-sage/60 p-4">
        <div className="flex items-start justify-between gap-3">
          <div><h3 className="text-base font-bold">Learned from your orders</h3><p className="text-sm text-muted">Computed only from orders you actually placed. Nothing is stored or guessed.</p></div>
          <label className="flex shrink-0 cursor-pointer items-center gap-2 text-sm font-semibold"><input type="checkbox" className="size-5 accent-[#1f6b45]" checked={prefs.inference_enabled} onChange={(e) => upd.mutate({ inference_enabled: e.target.checked })} />On</label>
        </div>
        {!prefs.inference_enabled ? <p className="mt-3 text-sm text-muted">Learning is off. Your order history is untouched.</p>
          : !inf || inf.based_on_orders === 0 ? <p className="mt-3 text-sm text-muted">No orders yet, so there's nothing to learn from. <Link href="/" className="font-semibold text-leaf underline">Place your first order</Link>.</p>
          : <div className="mt-3 space-y-3 text-sm">
              <p className="text-muted">Based on {inf.based_on_orders} order{inf.based_on_orders === 1 ? "" : "s"}{inf.average_order_inr != null && <> · average {inr(inf.average_order_inr)}</>}{inf.typical_spice != null && <> · typical spice {inf.typical_spice}/5</>}</p>
              <div className="flex flex-wrap gap-2">{inf.top_cuisines.map((c) => <Chip key={c.cuisine}>{c.cuisine} · {c.orders}×</Chip>)}</div>
              <ul className="divide-y divide-line">{inf.usual_dishes.map((d) => <li key={d.dish_id} className="flex items-center justify-between gap-3"><Link href={`/r/${d.restaurant_id}`} className="inline-flex min-h-11 items-center font-medium hover:underline">{d.name} <span className="text-muted">· {d.restaurant}</span></Link><span className="text-muted">{d.times}×</span></li>)}</ul>
            </div>}
      </div>
      <button type="button" onClick={() => reset.mutate()} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-chili underline-offset-2 hover:underline"><RotateCcw className="size-4" aria-hidden />Clear my taste preferences</button>
    </section>
  );
}

export default function ProfilePage() {
  const me = useMe(); const prefs = usePreferences(!!me.data); const qc = useQueryClient(); const router = useRouter();
  // The form below is rebuilt when the saved profile changes, so the confirmation must live outside it or it would vanish instantly.
  const [savedAt, setSavedAt] = useState<number | null>(null);
  if (me.isLoading) return <div className="mx-auto max-w-2xl space-y-6"><h1 className="text-3xl font-extrabold">Profile</h1><Skeleton className="h-[46rem]" /><Skeleton className="h-[34rem]" /></div>;
  if (!me.data) return <Empty icon={<Lock />} title="Log in to manage your profile" action={<Link href="/login?next=/profile"><Button>Log in</Button></Link>} />;
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-3xl font-extrabold">Profile</h1>
      {savedAt && <div role="status"><Notice tone="ok" title="Saved">Your menus, Constraint Passport and cart checks now use these rules.</Notice></div>}
      <SafetyForm key={JSON.stringify(me.data.profile)} profile={me.data.profile} onSaved={() => { setSavedAt(Date.now()); window.scrollTo({ top: 0, behavior: "smooth" }); }} />
      {prefs.data ? <PreferencesCard prefs={prefs.data} /> : <Skeleton className="h-[34rem]" />}
      <ConnectedApps />
      <Button variant="secondary" className="w-full sm:hidden" onClick={async () => { await api.post("/api/auth/logout"); qc.clear(); router.push("/"); router.refresh(); }}><LogOut className="size-4" aria-hidden />Log out</Button>
      <p className="text-center text-sm text-muted"><Link href="/orders" className="inline-flex min-h-11 items-center gap-1 font-semibold text-leaf hover:underline"><History className="size-4" aria-hidden />View order history</Link></p>
    </div>
  );
}
