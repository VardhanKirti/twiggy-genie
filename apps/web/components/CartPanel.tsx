"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Bike, Minus, Plus, ShoppingBag, Star, Trash2, Users, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCartUi } from "@/app/providers";
import { ApiError, api } from "@/lib/api";
import { cartSummary, qk, useActiveGroup, useCart, useCartMutation, useGroupLive, useMe } from "@/lib/hooks";
import { inr } from "@/lib/format";
import SharedCart from "./SharedCart";
import { DietMark, Empty, Modal, Notice, Skeleton, Spice, Button } from "./ui";

export function CartPanel({ onNavigate }: { onNavigate?: () => void }) {
  const me = useMe(); const cart = useCart(); const shared = useActiveGroup(!!me.data).data;
  if (!shared) return <OwnCart onNavigate={onNavigate} />;
  if (!cartSummary(cart.data, shared).separate) return <SharedCart group={shared} onNavigate={onNavigate} />;
  // Own cart from one restaurant and a shared cart from another: show both, own cart (what was just added) first.
  return (
    <div className="h-full overflow-y-auto">
      <OwnCart onNavigate={onNavigate} shared />
      <div className="border-t-4 border-line"><SharedCart group={shared} onNavigate={onNavigate} replacesOwnCart /></div>
    </div>
  );
}

function OwnCart({ onNavigate, shared = false }: { onNavigate?: (() => void) | undefined; shared?: boolean }) {
  const me = useMe(); const cart = useCart(); const mut = useCartMutation(); const qc = useQueryClient();
  const share = useMutation({
    mutationFn: () => api.post<{ group_id: string; join_token: string }>("/api/groups/from-cart"),
    onSuccess: async (g) => { sessionStorage.setItem(`tg.invite.${g.group_id}`, g.join_token); await qc.invalidateQueries({ queryKey: qk.activeGroup }); },
  });
  const c = cart.data;
  if (cart.isLoading) return <div className="space-y-3 p-5"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-16" /><Skeleton className="h-16" /></div>;
  if (cart.isError) return <div className="p-5"><Notice tone="error" title="Couldn't load your cart">{(cart.error as Error).message}</Notice></div>;
  const limits = [
    c?.request_budget_inr ? `up to ${inr(c.request_budget_inr)}` : "",
    c?.request_limits?.max_price_inr ? `up to ${inr(c.request_limits.max_price_inr)} per dish` : "",
    c?.request_limits?.max_eta_minutes ? `within ${c.request_limits.max_eta_minutes} min` : "",
    c?.request_limits?.diet ? `${c.request_limits.diet} only` : "",
    c?.request_limits?.exclude_allergens.length ? `no ${c.request_limits.exclude_allergens.join(", ").replace(/_/g, " ")}` : "",
  ].filter(Boolean).join(" · ");
  const limitsNote = limits && (
    <Notice tone="warn" title="Extra limits for this order">
      <span>{limits}</span>
      <button type="button" className="ml-2 min-h-11 font-semibold underline underline-offset-2" onClick={() => mut.mutate({ tool: "reset_cart_limits", args: {} })}>Remove limits and empty the cart</button>
    </Notice>
  );
  if (!c || c.items.length === 0)
    return <div className="space-y-3 p-5"><Empty icon={<ShoppingBag />} title="Your cart is empty">Add dishes from a restaurant. Only dishes that fit your diet and allergens can be added.</Empty>{limitsNote}</div>;
  const act = (tool: string, args: Record<string, unknown>) => mut.mutate({ tool, args });
  const err = mut.error instanceof ApiError ? mut.error : null;
  return (
    <div className={shared ? "flex flex-col" : "flex h-full flex-col"}>
      <div className={shared ? "space-y-3 px-5 py-3" : "flex-1 space-y-3 overflow-y-auto px-5 py-3"}>
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">{shared ? "Your own cart · from" : "From"}</p>
          <Link href={`/r/${c.restaurant?.restaurant_id}`} onClick={onNavigate} className="inline-flex min-h-11 items-center font-display text-lg font-bold hover:underline">{c.restaurant?.name}</Link>
        </div>
        {err && <Notice tone="error" title="That change was blocked">{err.message}</Notice>}
        {limitsNote}
        <ul className="stagger divide-y divide-line">
          {c.items.map((i) => (
            <li key={i.dish_id} className="flex items-center gap-2 py-2">
              <div className="self-start pt-1"><DietMark type={i.veg_type as "veg" | "egg" | "nonveg"} /></div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold leading-snug">{i.name}</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                  <b className="text-sm tabular-nums text-ink">{inr(i.line_total_inr)}</b>{i.quantity > 1 && <span>{inr(i.unit_price_inr)} each</span>}
                  {i.rating != null && <span className="inline-flex items-center gap-0.5"><Star className="size-3 fill-saffron text-saffron" aria-hidden />{i.rating.toFixed(1)}<span className="sr-only"> out of 5</span></span>}
                  <Spice level={i.spice_level} />
                </p>
              </div>
              <div className="shrink-0">
                <div className="inline-flex items-center rounded-lg border border-line bg-paper">
                  <button type="button" aria-label={`Decrease ${i.name}`} className="grid size-11 place-items-center rounded-l-lg hover:bg-sage/70 disabled:opacity-40" disabled={mut.isPending}
                    onClick={() => act(i.quantity <= 1 ? "remove_from_cart" : "update_cart_item", i.quantity <= 1 ? { dish_id: i.dish_id } : { dish_id: i.dish_id, quantity: i.quantity - 1 })}>
                    {i.quantity <= 1 ? <Trash2 className="size-4" aria-hidden /> : <Minus className="size-4" aria-hidden />}</button>
                  <span className="min-w-5 text-center text-sm font-bold" aria-live="polite"><span key={i.quantity} className="pop inline-block">{i.quantity}</span></span>
                  <button type="button" aria-label={`Increase ${i.name}`} className="grid size-11 place-items-center rounded-r-lg hover:bg-sage/70 disabled:opacity-40" disabled={mut.isPending || i.quantity >= 25}
                    onClick={() => act("update_cart_item", { dish_id: i.dish_id, quantity: i.quantity + 1 })}><Plus className="size-4" aria-hidden /></button>
                </div>
              </div>
            </li>
          ))}
        </ul>
        {me.data && !shared && <div className="rounded-xl border border-dashed border-leaf/60 bg-sage/40 p-3">
          <p className="text-sm font-semibold">Want your friends to add items to your cart?</p>
          <p className="text-xs text-muted">Friends can add to this cart through a link that works for 15 minutes.</p>
          <Button variant="secondary" className="mt-2 w-full" onClick={() => share.mutate()} loading={share.isPending}><Users className="size-4" aria-hidden />Generate invite link</Button>
          {share.isError && <p className="mt-1 text-sm text-chili">{(share.error as Error).message}</p>}
        </div>}
        {c.issues.length > 0 && (
          <Notice tone="warn" title="Needs attention before you can order">
            <ul className="mt-1 list-disc space-y-0.5 pl-4">{c.issues.map((i, k) => <li key={k}>{i.message}</li>)}</ul>
          </Notice>
        )}
      </div>
      <div className="space-y-2 border-t border-line bg-cream px-5 py-3">
        <div className="flex items-center gap-3 text-lg font-bold"><span>Total</span>
          <button type="button" className="mr-auto min-h-11 text-sm font-medium text-muted underline underline-offset-2" onClick={() => act("clear_cart", {})}>Clear cart</button>
          <span className="tabular-nums">{inr(c.total_inr)}</span></div>
        {c.eta && <p className="flex items-center gap-1.5 text-sm text-muted"><Bike className="size-4" aria-hidden />About {c.eta.minutes} min <span className="rounded bg-saffron-soft px-1.5 py-0.5 text-[11px] font-semibold text-ink">simulated</span></p>}
        {c.requires_acknowledgement.length > 0 && <p className="flex items-start gap-1.5 text-sm text-ink"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-saffron" aria-hidden />This order needs an extra confirmation at checkout.</p>}
        <Link href="/checkout" onClick={onNavigate} aria-disabled={c.issues.length > 0} className={c.issues.length > 0 ? "pointer-events-none block opacity-50" : "block"}>
          <Button className="w-full" disabled={c.issues.length > 0}>Review order</Button>
        </Link>
      </div>
    </div>
  );
}

export function CartDrawer() {
  const { open, setOpen } = useCartUi();
  return (
    <Modal open={open} onClose={() => setOpen(false)} title="Your cart" side>
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 className="text-xl font-bold">Your cart</h2>
          <button type="button" aria-label="Close cart" className="grid size-11 place-items-center rounded-xl hover:bg-sage/70" onClick={() => setOpen(false)}><X className="size-5" aria-hidden /></button>
        </div>
        <div className="min-h-0 flex-1"><CartPanel onNavigate={() => setOpen(false)} /></div>
      </div>
    </Modal>
  );
}

/** Sticky bottom bar on small screens: always one tap from the cart. */
export function MobileCartBar() {
  const me = useMe(); const cart = useCart(!!me.data); const shared = useActiveGroup(!!me.data).data; const { setOpen } = useCartUi(); const path = usePathname();
  useGroupLive(shared?.group_id);
  const c = cart.data;
  const { separate, count: n, total } = cartSummary(c, shared);
  if (!c || n === 0 || path.startsWith("/checkout") || path.startsWith("/login") || path.startsWith("/signup")) return null;
  return (
    <div className="rise fixed inset-x-3 bottom-[calc(var(--tabbar)+0.75rem)] z-30 lg:hidden">
      <button type="button" onClick={() => setOpen(true)} className="flex min-h-14 w-full items-center justify-between rounded-2xl bg-leaf px-5 text-white shadow-2xl">
        <span className="font-bold">{n} item{n === 1 ? "" : "s"} · {separate ? "2 carts" : shared ? `${shared.restaurant.name} (shared)` : c.restaurant?.name}</span><span className="font-extrabold tabular-nums">{inr(total)} ›</span>
      </button>
    </div>
  );
}
