"use client";
import { useQuery } from "@tanstack/react-query";
import { CloudRain, Snowflake, Sun, Sunrise } from "lucide-react";
import { useRouter } from "next/navigation";
import { api, type NowPicks, type Meal } from "@/lib/api";
import { qk } from "@/lib/hooks";
import DishCard from "./DishCard";
import { Skeleton } from "./ui";

export function ShelfSkeleton() {
  return <div className="rounded-card border border-saffron/50 bg-saffron-soft/50 p-4 sm:p-5" aria-busy><Skeleton className="h-7 w-56" /><div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3"><Skeleton className="h-[11.5rem]" /><Skeleton className="h-[11.5rem]" /><Skeleton className="hidden h-[11.5rem] xl:block" /></div><Skeleton className="mt-3 h-4 w-3/4" /></div>;
}

/** "Right now" shelf: time-of-day + live weather re-ranking of dishes that already passed the safety policy. */
export default function NowShelf({ userId, period }: { userId: string; period: Meal }) {
  const router = useRouter();
  const q = useQuery({ queryKey: [...qk.now, userId, period], staleTime: 5 * 60_000, refetchOnWindowFocus: true,
    refetchInterval: q => q.state.data?.weather.available ? 5 * 60_000 : 60_000, queryFn: () => api.get<NowPicks>("/api/recommendations/now?limit=6") });
  if (q.isLoading) return <ShelfSkeleton />;
  if (q.isError || !q.data || q.data.picks.length === 0) return null; // nothing honest to show: show nothing
  const d = q.data; const w = d.weather;
  const Icon = !w.available ? Sunrise : w.raining ? CloudRain : w.mood === "hot" ? Sun : w.mood === "cool" ? Snowflake : Sunrise;
  return (
    <section aria-labelledby="now-h" className="rounded-card border border-saffron/50 bg-saffron-soft/50 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="now-h" className="text-xl font-bold">Good for {d.period_label}</h2>
        <p className="inline-flex items-center gap-1.5 rounded-full bg-paper px-3 py-1 text-xs font-medium text-muted ring-1 ring-line">
          <Icon className="size-4 text-saffron" aria-hidden />
          {w.available ? <>{Math.round(w.temperature_c)}°C{w.raining ? (w.source === "MET Norway forecast" ? ", rain forecast" : ", rain") : ""} in {d.city} · {w.source}</> : "Weather unavailable: time of day only"}
        </p>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {d.picks.map((p) => <DishCard key={p.dish_id} dish={p} reasons={p.reasons.filter((r) => !r.startsWith("Rated") && !r.includes("(simulated)"))} restaurantId={p.restaurant.restaurant_id} restaurantName={p.restaurant.name} loggedIn onNeedLogin={() => router.push("/login")} />)}
      </div>
      <p className="mt-3 text-xs text-muted">{d.note}</p>
    </section>
  );
}
