"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiError, api, type Cart, type GroupView, type Order, type Preferences, type Profile } from "./api";

export const qk = { groups: ["groups"] as const, group: (id: string) => ["group", id] as const, now: ["now"] as const, me: ["me"] as const, cart: ["cart"] as const, orders: ["orders"] as const, order: (id: string) => ["order", id] as const, prefs: ["prefs"] as const, activeGroup: ["group-active"] as const };

export function useMe() {
  return useQuery({
    queryKey: qk.me, staleTime: 60_000, retry: false,
    queryFn: async () => { const r = await api.get<{ user_id: string | null; name?: string | null; profile: Profile | null }>("/api/auth/session"); return r.user_id && r.profile ? { user_id: r.user_id, name: r.name ?? null, profile: r.profile } : null; },
  });
}
export function useCart(enabled = true) {
  return useQuery({ queryKey: qk.cart, enabled, queryFn: () => api.tool<Cart>("view_cart"), staleTime: 5_000 });
}
/** The cart you have shared with friends and are still filling, or null. */
export const activeGroupQuery = { queryKey: qk.activeGroup, staleTime: 3_000, queryFn: () => api.get<{ group: GroupView | null }>("/api/groups/active").then((r) => r.group) };
export function useActiveGroup(enabled = true) {
  return useQuery({ ...activeGroupQuery, enabled, refetchInterval: (q) => (q.state.data ? 15_000 : false) }); // live updates come from useGroupLive
}
/** Re-reads the group the moment the server says it changed, so friends' additions appear without a refresh. */
export function useGroupLive(groupId: string | undefined) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!groupId) return;
    const es = new EventSource(`/api/groups/${groupId}/stream`);
    const reread = () => { void qc.invalidateQueries({ queryKey: qk.group(groupId) }); void qc.invalidateQueries({ queryKey: qk.activeGroup }); void qc.invalidateQueries({ queryKey: qk.cart }); };
    es.addEventListener("group", reread);
    es.addEventListener("end", () => { es.close(); reread(); });
    return () => es.close();
  }, [groupId, qc]);
}
/**
 * What the cart button and bar should show. A shared cart stands for the host's own cart only when both are for the same restaurant;
 * otherwise both are real and both are counted, so a dish can never be added somewhere the user cannot see it.
 */
export function cartSummary(cart: Cart | undefined, shared: GroupView | null | undefined) {
  const own = cart?.items ?? [];
  const separate = !!shared && own.length > 0 && cart?.restaurant?.restaurant_id !== shared.restaurant.restaurant_id;
  const lines = shared ? [...shared.members.flatMap((m) => m.items), ...(separate ? own : [])] : own;
  return { separate, count: lines.reduce((n, i) => n + i.quantity, 0), total: (shared?.total_inr ?? 0) + (!shared || separate ? cart?.total_inr ?? 0 : 0) };
}
export function useCartMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ tool, args }: { tool: string; args: Record<string, unknown> }) => {
      try { return await api.tool<Cart>(tool, args); }
      catch (e) {
        // The server keeps a shared cart in step. The one case it can't: your own cart is from elsewhere, so the dish goes only into the share.
        if (tool !== "add_to_cart" || !(e instanceof ApiError && e.code === "MULTI_RESTAURANT_CART")) throw e;
        const g = await qc.fetchQuery({ ...activeGroupQuery, staleTime: 0 }).catch(() => null);
        if (g?.status !== "open" || g.restaurant.restaurant_id !== args.restaurant_id) throw e;
        const have = g.members.find((m) => m.is_you)?.items.find((i) => i.dish_id === args.dish_id)?.quantity ?? 0;
        await api.put(`/api/groups/${g.group_id}/items`, { dish_id: args.dish_id, quantity: have + Number(args.quantity ?? 1) });
        return api.tool<Cart>("view_cart");
      }
    },
    onSuccess: (cart) => qc.setQueryData(qk.cart, cart),
    // A successful change already returned the new cart; only a failure needs it read again.
    onSettled: (_cart, error) => {
      void qc.invalidateQueries({ queryKey: ["meals"] });
      void qc.invalidateQueries({ queryKey: qk.now });
      if (error) void qc.invalidateQueries({ queryKey: qk.cart });
      void qc.invalidateQueries({ queryKey: qk.activeGroup });
    },
  });
}
/** How many of a dish the visible cart holds, and how to take one off it. A shared cart's line wins: it is what the panel shows. */
export function useDishQuantity(dishId: string, restaurantId: string, cart: Cart | undefined, shared: GroupView | null | undefined) {
  const qc = useQueryClient();
  const own = cart?.items.find((i) => i.dish_id === dishId)?.quantity ?? 0;
  const group = shared?.status === "open" && shared.restaurant.restaurant_id === restaurantId ? shared : null;
  const mine = group?.members.find((m) => m.is_you)?.items.find((i) => i.dish_id === dishId)?.quantity ?? 0;
  const m = useMutation({
    mutationFn: async () => {
      if (own > 0) qc.setQueryData(qk.cart, await api.tool<Cart>(own === 1 ? "remove_from_cart" : "update_cart_item", own === 1 ? { dish_id: dishId } : { dish_id: dishId, quantity: own - 1 }));
      else if (group) await api.put(`/api/groups/${group.group_id}/items`, { dish_id: dishId, quantity: mine - 1 });
    },
    onSettled: async (_data, error) => {
      void qc.invalidateQueries({ queryKey: ["meals"] });
      void qc.invalidateQueries({ queryKey: qk.now });
      if (error || group) await Promise.all([qc.invalidateQueries({ queryKey: qk.cart }), qc.invalidateQueries({ queryKey: qk.activeGroup })]);
    },
  });
  return { quantity: mine || own, decrease: () => m.mutate(), decreasing: m.isPending, error: m.error?.message ?? null };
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
