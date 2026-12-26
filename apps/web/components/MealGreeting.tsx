"use client";
import { useQuery } from "@tanstack/react-query";
import { CloudRain, Coffee, Moon, Snowflake, Sun, Sunset } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { MEAL_LABEL, TIME_OF_DAY, mealQuery, useMealNow, weatherWords } from "@/lib/meal";
import type { Meal } from "@/lib/api";
import { Button, Skeleton } from "./ui";

const ICON = { breakfast: Coffee, lunch: Sun, snacks: Sunset, dinner: Moon, late_night: Moon } as const;

/** "It's a lovely morning, Asha. Would you like me to show breakfast items?" Time is India time; weather is live or left out. */
export default function MealGreeting({ userId, name }: { userId: string; name: string | null }) {
  const now = useMealNow();
  if (!now) return <Skeleton className="h-36" />;
  return <Greeting key={now} now={now} userId={userId} name={name} />;
}

function Greeting({ now, userId, name }: { now: Meal; userId: string; name: string | null }) {
  const router = useRouter();
  const meal = now;
  const q = useQuery(mealQuery(meal, userId));
  const key = `tg.meal.dismissed.${userId}.${now}.${new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date())}`;
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => { try { setDismissed(sessionStorage.getItem(key) === "1"); } catch { /* storage blocked: just show it */ } }, [key]);
  if (dismissed) return null;
  const w = q.data?.weather;
  const { adjective, line } = weatherWords(w);
  const Icon = w?.available && w.raining ? CloudRain : w?.available && w.mood === "cool" ? Snowflake : ICON[now];
  const first = name?.trim().split(/\s+/)[0];
  return (
    <section aria-labelledby="meal-h" className="rounded-card border border-saffron/50 bg-saffron-soft/60 p-5">
      <div className="flex items-start gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-full bg-paper ring-1 ring-line"><Icon className="size-6 text-saffron" aria-hidden /></span>
        <div className="min-w-0">
          <h2 id="meal-h" className="text-xl font-bold sm:text-2xl">It&apos;s a {adjective} {TIME_OF_DAY[now]}{first ? `, ${first}` : ""}.</h2>
          {line && <p className="text-sm text-muted">{line}</p>}
          <p className="mt-1 font-medium">Would you like me to show {MEAL_LABEL[now]}{meal === "snacks" || meal === "late_night" ? "" : " items"}?</p>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={() => router.push(`/meals?m=${meal}`)}>Yes, show me</Button>
        <Button variant="secondary" onClick={() => { setDismissed(true); try { sessionStorage.setItem(key, "1"); } catch { /* ignore */ } }}>Not now</Button>
      </div>
      {w?.available && <p className="mt-3 text-xs text-muted">{Math.round(w.temperature_c)}°C{w.raining ? (w.source === "MET Norway forecast" ? ", rain forecast" : ", rain") : ""} in {q.data!.city} · weather from {w.source}</p>}
    </section>
  );
}
