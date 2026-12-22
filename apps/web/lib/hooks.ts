"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, type Cart, type Order, type Preferences, type Profile } from "./api";

export const qk = { groups: ["groups"] as const, group: (id: string) => ["group", id] as const, now: ["now"] as const, me: ["me"] as const, cart: ["cart"] as const, orders: ["orders"] as const, order: (id: string) => ["order", id] as const, prefs: ["prefs"] as const };

export function useMe() {
  return useQuery({
    queryKey: qk.me, staleTime: 60_000, retry: false,
    queryFn: async () => { const r = await api.get<{ user_id: string | null; profile: Profile | null }>("/api/auth/session"); return r.user_id && r.profile ? { user_id: r.user_id, profile: r.profile } : null; },
  });
}
export function useCart(enabled = true) {
  return useQuery({ queryKey: qk.cart, enabled, queryFn: () => api.tool<Cart>("view_cart"), staleTime: 5_000 });
}
export function useCartMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tool, args }: { tool: string; args: Record<string, unknown> }) => api.tool<Cart>(tool, args),
    onSuccess: (cart) => qc.setQueryData(qk.cart, cart),
    onSettled: () => { void qc.invalidateQueries({ queryKey: qk.cart }); },
  });
}
export function useOrders(enabled = true) {
  return useQuery({ queryKey: qk.orders, enabled, queryFn: () => api.tool<{ orders: Order[] }>("list_orders", { limit: 20 }).then((r) => r.orders) });
}
export function usePreferences(enabled = true) {
  return useQuery({ queryKey: qk.prefs, enabled, queryFn: () => api.get<Preferences>("/api/preferences") });
}

/** Temporary, per-session ordering preferences (not safety). Kept locally; the server never trusts them for safety. */
export interface OrderingPrefs { maxPrice: number | null; maxEta: number | null; minRating: number | null; maxSpice: number | null }
const DEFAULT_PREFS: OrderingPrefs = { maxPrice: null, maxEta: null, minRating: null, maxSpice: null };
export function useOrderingPrefs() {
  const [p, setP] = useState<OrderingPrefs>(DEFAULT_PREFS);
  useEffect(() => { try { const s = sessionStorage.getItem("tg.prefs"); if (s) setP({ ...DEFAULT_PREFS, ...JSON.parse(s) }); } catch { /* ignore */ } }, []);
  const update = (patch: Partial<OrderingPrefs>) => setP((cur) => { const n = { ...cur, ...patch }; try { sessionStorage.setItem("tg.prefs", JSON.stringify(n)); } catch { /* ignore */ } return n; });
  return [p, update, () => update(DEFAULT_PREFS)] as const;
}
export const prefsActive = (p: OrderingPrefs) => Object.values(p).some((v) => v !== null);
