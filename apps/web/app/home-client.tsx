"use client";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Search, ShieldCheck, Sparkles, Store, Timer } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import ConstraintPassport from "@/components/ConstraintPassport";
import DishCard from "@/components/DishCard";
import MealGreeting from "@/components/MealGreeting";
import RestaurantCard from "@/components/RestaurantCard";
import UsualPrompt from "@/components/UsualPrompt";
import { Button, CardSkeletons, Chip, DishSkeletons, Empty, Notice, Skeleton } from "@/components/ui";
import { CITIES, CUISINES, api, type CatalogRestaurant, type SearchResult } from "@/lib/api";
import { prefsActive, useMe, useOrderingPrefs } from "@/lib/hooks";
import { inr } from "@/lib/format";

function useDebounced<T>(v: T, ms = 350) { const [d, setD] = useState(v); useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]); return d; }

export default function Home({ hasSession }: { hasSession: boolean }) {
  const me = useMe(); const user = me.data; const router = useRouter();
  const [guestCity, setGuestCity] = useState<string>("Bengaluru");
  // A returning visitor's city is remembered, so restaurants load alongside the session check instead of after it.
  const [lastCity, setLastCity] = useState<string | null>(null);
  useEffect(() => { try { setLastCity(localStorage.getItem("tg.city")); } catch { /* storage blocked */ } }, []);
  useEffect(() => { if (user) try { localStorage.setItem("tg.city", user.profile.city); } catch { /* ignore */ } }, [user]);
  const waiting = hasSession && me.isLoading;
  const city = user?.profile.city ?? (waiting ? lastCity ?? guestCity : guestCity);
  const [cuisine, setCuisine] = useState<string | null>(null); const [openOnly, setOpenOnly] = useState(false);
  const [q, setQ] = useState(""); const dq = useDebounced(q.trim());
  const [prefs, setPrefs, resetPrefs] = useOrderingPrefs();

  const restaurants = useQuery({ queryKey: ["catalog", city], queryFn: () => api.get<{ restaurants: CatalogRestaurant[] }>(`/api/catalog/restaurants?city=${encodeURIComponent(city)}`).then((r) => r.restaurants), enabled: !waiting || !!lastCity, staleTime: 300_000, gcTime: 1_800_000, placeholderData: (previous) => previous });
  const dishMode = !!user && (dq.length >= 2 || prefsActive(prefs));
  const dish = useQuery({
    queryKey: ["dish-search", dq, prefs, cuisine], enabled: dishMode,
    queryFn: () => api.tool<SearchResult>("search_restaurants", {
      ...(dq ? { query: dq } : {}), ...(cuisine ? { cuisine } : {}), ...(prefs.maxPrice ? { max_price: prefs.maxPrice } : {}), ...(prefs.maxEta ? { max_eta_minutes: prefs.maxEta } : {}),
      ...(prefs.minRating ? { min_rating: prefs.minRating } : {}), ...(prefs.maxSpice != null ? { max_spice: prefs.maxSpice } : {}), limit: 12,
    }),
  });

  const list = useMemo(() => (restaurants.data ?? [])
    .filter((r) => (!cuisine || r.cuisine === cuisine) && (!openOnly || r.is_open) && (!prefs.minRating || r.rating >= prefs.minRating))
    .sort((a, b) => Number(b.is_open) - Number(a.is_open) || b.rating - a.rating || a.name.localeCompare(b.name)), [restaurants.data, cuisine, openOnly, prefs.minRating]);

  // While the session check is in flight, a visitor with a session cookie gets the signed-in layout (as skeletons) so nothing jumps.
  const expectUser = !!user || (hasSession && me.isLoading);
  const goLogin = () => router.push("/login?next=/");

  return (
    <div className="space-y-8">
      {!user && (!hasSession || !me.isLoading) && (
        <section className="on-brand hero relative overflow-hidden stagger rounded-[2rem] bg-leaf-dark px-6 py-10 text-cream shadow-card sm:px-12 sm:py-14">
          <p className="inline-flex items-center gap-1.5 rounded-full bg-cream/10 px-3 py-1 text-xs font-semibold uppercase tracking-widest"><Sparkles className="size-3.5 text-saffron" aria-hidden />Verified food ordering</p>
          <h1 className="mt-4 max-w-2xl text-4xl font-extrabold leading-[1.05] sm:text-6xl">Dinner that follows <span className="text-saffron">your rules.</span></h1>
          <p className="mt-4 max-w-xl text-lg text-cream/85">Tell us your diet, allergies and budget once. Every dish, price and order is checked by the server before you can place it. Nothing is ever added "just in case".</p>
          <div className="mt-7 flex flex-wrap gap-3"><Link href="/signup"><Button variant="saffron" className="px-6">Get started <ArrowRight className="size-4" aria-hidden /></Button></Link><Link href="/login"><Button variant="inverse">I have an account</Button></Link></div>
          <ul className="mt-9 grid gap-3 text-sm sm:grid-cols-3">
            {[[ShieldCheck, "Safety receipt on every order", "Diet, allergens, price and availability re-checked at the last second."], [Timer, "Honest delivery estimates", "Prep time plus distance, clearly labelled as simulated."], [Store, "120 restaurants, 6 cities", "Real catalogue data. Closed kitchens can't take orders."]].map(([I, t, d]) => {
              const Icon = I as typeof ShieldCheck; return <li key={t as string} className="rounded-2xl bg-cream/10 p-4"><Icon className="size-5 text-saffron" aria-hidden /><p className="mt-2 font-bold">{t as string}</p><p className="text-cream/75">{d as string}</p></li>; })}
          </ul>
        </section>
      )}

      {expectUser ? <h1 className="text-3xl font-extrabold sm:text-4xl">What are you craving today?</h1> : null}

      <div className="grid gap-8 lg:grid-cols-[1fr_20rem]">
        <div className="min-w-0 space-y-5">
          {user && (
            <details className="group rounded-2xl border border-line bg-paper shadow-card lg:hidden">
              <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 px-4 text-sm font-semibold">
                <span className="min-w-0 truncate">Your rules: {user.profile.diet}{user.profile.allergens_canonical.length ? ` · no ${user.profile.allergens_canonical.join(", ").replace(/_/g, " ")}` : ""}{prefsActive(prefs) ? " · filters on" : ""}</span>
                <span className="shrink-0 text-leaf group-open:hidden">Open</span><span className="hidden shrink-0 text-leaf group-open:inline">Close</span>
              </summary>
              <div className="p-2"><ConstraintPassport profile={user.profile} prefs={prefs} onChange={setPrefs} onReset={resetPrefs} summary={dish.data ? { eligible: dish.data.eligible_dish_count, filteredOut: dish.data.filtered_out } : undefined} /></div>
            </details>
          )}
          <div className="flex flex-col gap-3 sm:flex-row">
            {expectUser ? (
              <div className="relative flex-1">
                <label htmlFor="q" className="sr-only">Search dishes</label>
                <Search className="pointer-events-none absolute left-3.5 top-1/2 size-5 -translate-y-1/2 text-muted" aria-hidden />
                <input id="q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search dishes, e.g. dosa, paneer, biryani" disabled={!user} className="min-h-12 w-full rounded-2xl border border-line bg-paper pl-11 pr-4 text-base shadow-card disabled:opacity-70" />
              </div>
            ) : (
              <label className="flex-1 text-sm font-semibold">Browsing restaurants in
                <select value={guestCity} onChange={(e) => setGuestCity(e.target.value)} className="mt-1 min-h-12 w-full rounded-2xl border border-line bg-paper px-4 text-base">{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
            )}
          </div>

          <div className="scroll-fade -mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0" role="group" aria-label="Filter by cuisine">
            <Chip active={cuisine === null} onClick={() => setCuisine(null)}>All</Chip>
            {CUISINES.map((c) => <Chip key={c} active={cuisine === c} onClick={() => setCuisine(cuisine === c ? null : c)}>{c}</Chip>)}
            <Chip active={openOnly} onClick={() => setOpenOnly(!openOnly)}>Open now</Chip>
          </div>

          {user && !dishMode && !cuisine && <UsualPrompt userId={user.user_id} />}

          {expectUser && !dishMode && !cuisine && (user ? <MealGreeting userId={user.user_id} name={user.name} /> : <Skeleton className="h-36" />)}

          {dishMode ? (
            <section aria-live="polite" aria-busy={dish.isFetching}>
              <h2 className="text-xl font-bold">Dishes that fit you</h2>
              {dish.isLoading ? <DishSkeletons count={4} className="mt-3" />
                : dish.isError ? <Notice tone="error" className="mt-3" title="Search failed">{(dish.error as Error).message}</Notice>
                : dish.data && dish.data.results.length === 0 ? <Empty icon={<Search />} title="Nothing matches all of that" action={<Button variant="secondary" onClick={() => { setQ(""); resetPrefs(); setCuisine(null); }}>Clear filters</Button>}>We never relax your diet or allergen rules to find a match. Try loosening the price, time or spice preferences.</Empty>
                : <div className="mt-3 space-y-6">
                    {dish.data?.results.map((r) => (
                      <div key={r.restaurant_id}>
                        <div className="mb-2 flex items-baseline justify-between gap-2">
                          <Link href={`/r/${r.restaurant_id}`} className="text-lg font-bold hover:underline">{r.name}</Link>
                          <span className="text-sm text-muted">{r.cuisine} · {r.rating.toFixed(1)}★ · {r.distance_km.toFixed(1)} km{!r.is_open && " · closed"}</span>
                        </div>
                        <div className="stagger grid gap-3 sm:grid-cols-2">{r.dishes.map((d) => <DishCard key={d.dish_id} dish={d} restaurantId={r.restaurant_id} restaurantName={r.name} limits={dish.data?.order_limits} loggedIn onNeedLogin={goLogin} />)}</div>
                      </div>
                    ))}
                  </div>}
            </section>
          ) : (
            <section aria-busy={restaurants.isLoading}>
              <h2 className="text-xl font-bold">{cuisine ?? "All"} restaurants in {city} <span className="text-base font-medium text-muted">({list.length})</span></h2>
              {restaurants.isLoading ? <CardSkeletons count={6} className="mt-3" />
                : restaurants.isError ? <Notice tone="error" className="mt-3" title="Couldn't load restaurants">{(restaurants.error as Error).message}</Notice>
                : list.length === 0 ? <Empty icon={<Store />} title="No restaurants match" action={<Button variant="secondary" onClick={() => { setCuisine(null); setOpenOnly(false); }}>Reset filters</Button>}>Try another cuisine or show closed restaurants too.</Empty>
                : <div className="stagger mt-3 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{list.map((r) => <RestaurantCard key={r.restaurant_id} r={r} />)}</div>}
            </section>
          )}
        </div>

        <aside className={expectUser ? "hidden space-y-4 lg:sticky lg:top-24 lg:block lg:self-start" : "space-y-4 lg:sticky lg:top-24 lg:self-start"} aria-label="Your constraints">
          {expectUser && !user ? <Skeleton className="h-[27rem]" /> : user ? (
            <ConstraintPassport profile={user.profile} prefs={prefs} onChange={setPrefs} onReset={resetPrefs} summary={dish.data ? { eligible: dish.data.eligible_dish_count, filteredOut: dish.data.filtered_out } : undefined} />
          ) : (
            <div className="rounded-card border border-line bg-paper p-5 shadow-card"><h2 className="text-lg font-bold">Your rules, enforced</h2><p className="mt-1 text-sm text-muted">Sign up to set your diet and allergens. Dishes that don't fit are hidden or clearly marked, and can't be added to a cart.</p><Link href="/signup" className="mt-4 block"><Button className="w-full">Create account</Button></Link></div>
          )}
          {user?.profile.default_budget_inr != null && <p className="text-xs text-muted">Orders above {inr(user.profile.default_budget_inr)} (your usual budget) or ₹2,000 need an extra confirmation.</p>}
        </aside>
      </div>
    </div>
  );
}
