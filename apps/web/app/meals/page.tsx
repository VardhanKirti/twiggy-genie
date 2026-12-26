"use client";
import { useQuery } from "@tanstack/react-query";
import { Star, Utensils } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import DishCard from "@/components/DishCard";
import NowShelf from "@/components/NowShelf";
import { Button, Chip, Empty, Notice, Skeleton } from "@/components/ui";
import { useMe } from "@/lib/hooks";
import { MEAL_LABEL, mealQuery, useMealNow, weatherWords } from "@/lib/meal";
import type { Meal } from "@/lib/api";

const TABS: Meal[] = ["breakfast", "lunch", "snacks", "dinner", "late_night"];

export default function MealsPage() {
  return <Suspense fallback={<Skeleton className="h-64" />}><Meals /></Suspense>;
}

function Meals() {
  const me = useMe(); const router = useRouter(); const now = useMealNow();
  const asked = useSearchParams().get("m") as Meal | null;
  const meal = asked && TABS.includes(asked) ? asked : now;
  const q = useQuery({ ...mealQuery(meal ?? "lunch", me.data?.user_id ?? ""), enabled: !!me.data && !!meal });

  if (me.isLoading || !meal) return <Skeleton className="h-64" />;
  if (!me.data) return <Empty icon={<Utensils />} title="Log in to see meals that fit you" action={<Link href="/login?next=/meals"><Button>Log in</Button></Link>} />;
  const d = q.data;
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-3xl font-extrabold capitalize sm:text-4xl">{MEAL_LABEL[meal]}</h1>
        <p className="mt-1 text-muted">{d ? weatherWords(d.weather).line ?? `Dishes that fit your rules, from restaurants in ${d.city}.` : "Finding dishes that fit your rules…"}</p>
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Choose a meal">
          {TABS.map((t) => <Chip key={t} active={t === meal} onClick={() => router.replace(`/meals?m=${t}`)}><span className="capitalize">{MEAL_LABEL[t]}</span></Chip>)}
        </div>
      </header>

      {now === meal && <NowShelf userId={me.data.user_id} period={meal} />}

      {q.isLoading ? <div className="grid gap-3 sm:grid-cols-2"><Skeleton className="h-44" /><Skeleton className="h-44" /></div>
        : q.isError ? <Notice tone="error" title="Couldn't load these dishes">{(q.error as Error).message}</Notice>
        : d && d.restaurants.length === 0 ? <Empty icon={<Utensils />} title={`No ${MEAL_LABEL[meal]} dishes fit right now`} action={<Link href="/"><Button variant="secondary">Browse all restaurants</Button></Link>}>We never relax your diet or allergen rules to fill the list.</Empty>
        : d?.restaurants.map((r) => (
          <section key={r.restaurant_id} aria-labelledby={`r-${r.restaurant_id}`}>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <h2 id={`r-${r.restaurant_id}`} className="text-xl font-bold">{r.name}</h2>
              <p className="inline-flex items-center gap-2 text-sm text-muted">{r.cuisine}<span className="inline-flex items-center gap-1"><Star className="size-3.5 fill-saffron text-saffron" aria-hidden />{r.rating.toFixed(1)}</span>
                <Link href={`/r/${r.restaurant_id}`} className="font-semibold text-leaf underline-offset-2 hover:underline">Full menu</Link></p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {r.dishes.map((x) => <DishCard key={x.dish_id} dish={x} reasons={x.reasons.filter(r => !r.startsWith("Rated") && !r.includes("(simulated)") && !r.startsWith("A typical"))} restaurantId={r.restaurant_id} restaurantName={r.name} loggedIn onNeedLogin={() => router.push("/login")} />)}
            </div>
          </section>
        ))}
      {d && <p className="text-xs text-muted">{d.note}</p>}
    </div>
  );
}
