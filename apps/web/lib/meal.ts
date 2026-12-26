"use client";
import { useEffect, useState } from "react";
import { api, type Meal, type MealMenu, type NowPicks } from "./api";

/** Same IST boundaries as the server (apps/api/src/services/recommendations.ts). The device's own time zone is ignored. */
export function mealAt(d: Date): Meal {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }).format(d)) % 24;
  return h >= 6 && h < 11 ? "breakfast" : h >= 11 && h < 15 ? "lunch" : h >= 15 && h < 19 ? "snacks" : h >= 19 && h < 23 ? "dinner" : "late_night";
}
/** The meal right now, re-checked every half minute so an open tab moves from lunch to snacks by itself. */
export function useMealNow(): Meal | null {
  const [m, setM] = useState<Meal | null>(null); // null until mounted: the server render must not guess
  useEffect(() => { const tick = () => setM(mealAt(new Date())); tick(); const t = setInterval(tick, 30_000); return () => clearInterval(t); }, []);
  return m;
}
export const TIME_OF_DAY: Record<Meal, string> = { breakfast: "morning", lunch: "afternoon", snacks: "evening", dinner: "night", late_night: "night" };
export const MEAL_LABEL: Record<Meal, string> = { breakfast: "breakfast", lunch: "lunch", snacks: "evening snacks", dinner: "dinner", late_night: "late-night bites" };
export const mealQuery = (m: Meal, userId: string) => ({
  queryKey: ["meals", userId, m],
  staleTime: 5 * 60_000,
  refetchInterval: (q: { state: { data: MealMenu | undefined } }) => q.state.data?.weather.available ? 5 * 60_000 : 60_000,
  refetchOnWindowFocus: true,
  queryFn: () => api.get<MealMenu>(`/api/recommendations/meals?period=${m}`),
});

export function weatherWords(w: NowPicks["weather"] | undefined): { adjective: string; line: string | null } {
  if (!w?.available) return { adjective: "lovely", line: w ? "Weather unavailable. Picks still match your meal and preferences." : null };
  if (w.source === "MET Norway forecast") {
    if (w.raining) return { adjective: "lovely", line: "Rain is forecast, so we favour warm dishes." };
    if (w.mood === "hot") return { adjective: "lovely", line: "Warm weather is forecast, so we favour cooling dishes." };
    if (w.mood === "cool") return { adjective: "lovely", line: "Cool weather is forecast, so we favour warm dishes." };
  }
  if (w.raining) return { adjective: "rainy", line: "Something hot would be nice in this rain, so we favour warm dishes." };
  if (w.mood === "hot") return { adjective: "hot", line: "It's warm out, so we favour light, cooling dishes." };
  if (w.mood === "cool") return { adjective: "cool", line: "It's a bit chilly, so we favour warm dishes." };
  return { adjective: "lovely", line: null };
}
