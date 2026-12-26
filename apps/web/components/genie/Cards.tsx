"use client";
import { CheckCircle2, ChevronRight, Loader2, Wrench, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import DishCard from "@/components/DishCard";
import SafetyReceipt from "@/components/SafetyReceipt";
import { Button, Notice } from "@/components/ui";
import { cn, inr } from "@/lib/format";
import type { AssistantMsg, Constraints, ToolStep } from "@/lib/genie";

const TOOL_LABEL: Record<string, string> = {
  search_restaurants: "Searched the menu", get_menu: "Read a menu", add_to_cart: "Added to cart", update_cart_item: "Changed a quantity", remove_from_cart: "Removed from cart",
  replace_cart_item: "Swapped an item", switch_restaurant: "Switched restaurants", clear_cart: "Cleared the cart", view_cart: "Checked your cart", preview_order: "Prepared an order summary", place_order: "Placed the order",
  track_order: "Checked order status", list_orders: "Looked at your orders", cancel_order: "Cancelled an order", get_profile: "Read your safety profile",
};

/** "What Genie did": real tool names, outcomes and timings. No hidden prompts or reasoning. */
export function ToolTimeline({ tools, defaultOpen = false }: { tools: ToolStep[]; defaultOpen?: boolean }) {
  if (tools.length === 0) return null;
  const ms = tools.reduce((n, t) => n + (t.ms ?? 0), 0);
  return (
    <details open={defaultOpen} className="group rounded-xl border border-line bg-cream/60 text-sm">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 font-semibold text-muted [&::-webkit-details-marker]:hidden">
        <Wrench className="size-4" aria-hidden />What Genie did <span className="font-normal">({tools.length} step{tools.length === 1 ? "" : "s"}{ms ? `, ${ms} ms` : ""})</span>
        <ChevronRight className="ml-auto size-4 transition-transform group-open:rotate-90" aria-hidden />
      </summary>
      <ol className="space-y-1.5 border-t border-line px-3 py-2">
        {tools.map((t, i) => (
          <li key={i} className="flex items-start gap-2">
            {t.status === "running" ? <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted" aria-label="running" /> : t.status === "ok" ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-leaf" aria-label="succeeded" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-chili" aria-label="refused or failed" />}
            <span className="min-w-0"><span className="font-semibold">{TOOL_LABEL[t.name] ?? t.name}</span> <code className="rounded bg-sage/60 px-1 text-[11px]">{t.name}</code>
              {t.ms !== undefined && <span className="text-muted"> · {t.ms} ms</span>}
              {t.summary && <span className="block break-words text-muted">{t.summary}</span>}
              {t.status === "error" && t.code && <span className="block text-xs font-semibold text-chili">{t.code}</span>}</span>
          </li>))}
      </ol>
    </details>
  );
}

export function ConstraintChips({ c }: { c?: Constraints | undefined }) {
  if (!c) return null;
  const chips: string[] = [];
  if (c.diet) chips.push(c.diet === "nonveg" ? "non-veg" : c.diet);
  for (const a of c.extraAllergens ?? []) chips.push(`no ${a.replaceAll("_", " ")}`);
  if (c.maxTotalInr) chips.push(`total under ${inr(c.maxTotalInr)}`);
  if (c.maxPriceInr) chips.push(`each under ${inr(c.maxPriceInr)}`);
  if (c.maxEtaMinutes) chips.push(`within ${c.maxEtaMinutes} min`);
  if (c.minSpice) chips.push(`spice ≥ ${c.minSpice}`);
  if (c.maxSpice !== undefined) chips.push(`spice ≤ ${c.maxSpice}`);
  if (c.cuisine) chips.push(c.cuisine);
  if (chips.length === 0) return null;
  return <p className="flex flex-wrap items-center gap-1.5 text-xs"><span className="font-semibold text-muted">Understood:</span>{chips.map((x) => <span key={x} className="rounded-full bg-saffron-soft px-2 py-0.5 font-semibold">{x}</span>)}</p>;
}

export function PreviewCard({ m, active, busy, onAction }: { m: AssistantMsg; active: boolean; busy: boolean; onAction: (a: "approve" | "decline" | "refresh") => void }) {
  const p = m.preview!; const [left, setLeft] = useState(() => secondsLeft(m));
  useEffect(() => { if (!active) return; const t = setInterval(() => setLeft(secondsLeft(m)), 1000); return () => clearInterval(t); }, [active, m]);
  const expired = left <= 0; const live = active && !expired;
  return (
    <section aria-label="Order summary awaiting your approval" className="rounded-card border-2 border-leaf/40 bg-paper p-4 shadow-card">
      <h3 className="text-lg font-bold">{p.restaurant.name}</h3>
      <ul className="mt-2 divide-y divide-line text-sm">{p.items.map((i) => <li key={i.dish_id} className="flex justify-between gap-3 py-1.5"><span>{i.quantity} × {i.name}</span><span className="tabular-nums">{inr(i.line_total_inr)}</span></li>)}</ul>
      <p className="mt-2 flex justify-between border-t border-line pt-2 text-lg font-extrabold"><span>Total</span><span className="tabular-nums">{inr(p.total_inr)}</span></p>
      {p.eta && <p className="text-xs text-muted">About {p.eta.minutes} min (simulated estimate) to {p.delivery.address}, {p.delivery.city}</p>}
      <div className="mt-3"><SafetyReceipt receipt={p.safety_receipt} total={p.total_inr} /></div>
      {p.requires_acknowledgement.length > 0 && <Notice tone="warn" className="mt-3" title="Extra confirmation needed">{p.requires_acknowledgement.includes("high_value") ? "This order is above ₹2,000. " : ""}{p.requires_acknowledgement.includes("default_budget") ? "It exceeds your default budget. " : ""}Genie will ask you to approve the higher total explicitly.</Notice>}
      <p className="mt-3 text-xs text-muted">{p.simulated.note}</p>
      {live ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button onClick={() => onAction("approve")} disabled={busy}>Approve &amp; place order</Button>
          <Button variant="secondary" onClick={() => onAction("decline")} disabled={busy}>Not yet</Button>
          <span className="text-xs text-muted" role="timer" aria-label="Time left to approve">Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</span>
        </div>
      ) : expired && active ? (
        <div className="mt-3 flex flex-wrap items-center gap-2"><p className="text-sm font-semibold text-muted">This summary expired.</p><Button variant="secondary" onClick={() => onAction("refresh")} disabled={busy}>Show a fresh summary</Button></div>
      ) : <p className="mt-3 text-sm font-semibold text-muted">This summary is no longer current.</p>}
    </section>
  );
}
const secondsLeft = (m: AssistantMsg) => Math.max(0, Math.round(((m.previewAt ?? Date.now()) + (m.preview?.expires_in_seconds ?? 0) * 1000 - Date.now()) / 1000));

/** A substitute Genie OFFERED but has not added. The buttons send the same whole-message "yes"/"no" the server's consent gate accepts. */
export function OfferCard({ offer, active, busy, onAnswer }: { offer: NonNullable<AssistantMsg["offer"]>; active: boolean; busy: boolean; onAnswer: (yes: boolean) => void }) {
  return (
    <section aria-label="Substitute offer awaiting your answer" className="rounded-card border-2 border-saffron/60 bg-saffron-soft/50 p-4">
      <p className="text-sm font-bold">{offer.requested ? `Instead of "${offer.requested}"` : "Closest safe option"}</p>
      <p className="text-lg font-extrabold">{offer.quantity > 1 ? `${offer.quantity} × ` : ""}{offer.name} <span className="font-semibold tabular-nums">· {inr(offer.price_inr)}</span></p>
      {offer.restaurant && <p className="text-sm text-muted">from {offer.restaurant}. Nothing has been added to your cart.</p>}
      {active ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={() => onAnswer(true)} disabled={busy}>Yes, add it</Button>
          <Button variant="secondary" onClick={() => onAnswer(false)} disabled={busy}>No thanks</Button>
        </div>
      ) : <p className="mt-2 text-sm font-semibold text-muted">This offer is no longer open.</p>}
    </section>
  );
}

export function CandidatesCard({ results }: { results: NonNullable<AssistantMsg["candidates"]> }) {
  const router = useRouter();
  return (
    <section aria-label="Options Genie found" className="space-y-3">
      {results.results.map((r) => (
        <div key={r.restaurant_id}>
          <p className="mb-1.5 text-sm font-bold"><Link href={`/r/${r.restaurant_id}`} className="hover:underline">{r.name}</Link> <span className="font-normal text-muted">· {r.cuisine} · {r.rating.toFixed(1)}★ · {r.distance_km} km</span></p>
          <div className="stagger grid gap-3 sm:grid-cols-2">{r.dishes.map((d) => <DishCard key={d.dish_id} dish={d} restaurantId={r.restaurant_id} restaurantName={r.name} limits={results.order_limits} loggedIn onNeedLogin={() => router.push("/login")} />)}</div>
        </div>))}
      <p className="text-xs text-muted">Every dish above passed your diet, allergen and availability checks. Prices and times come from the system, not from the chat text.</p>
    </section>
  );
}

export function CartCard({ cart, historical = false }: { cart: NonNullable<AssistantMsg["cart"]>; historical?: boolean }) {
  if (cart.items.length === 0) return <p className="rounded-xl border border-line bg-paper p-3 text-sm text-muted">{historical ? "Cart at this point in the chat was empty." : "Your cart is empty."}</p>;
  return (
    <section aria-label="Your cart" className="rounded-card border border-line bg-paper p-4">
      <h3 className="font-bold">{historical ? "Cart at this point in the chat" : "Your cart"}{cart.restaurant ? ` · ${cart.restaurant.name}` : ""}</h3>
      <ul className="mt-1 text-sm">{cart.items.map((i) => <li key={i.dish_id} className="flex justify-between gap-3 py-0.5"><span>{i.quantity} × {i.name}</span><span className="tabular-nums">{inr(i.line_total_inr)}</span></li>)}</ul>
      <p className="mt-1 flex justify-between border-t border-line pt-1 font-bold"><span>Total</span><span className="tabular-nums">{inr(cart.total_inr)}</span></p>
    </section>
  );
}

export function OrderCard({ order }: { order: NonNullable<AssistantMsg["order"]> }) {
  const [status, setStatus] = useState(order.status);
  useEffect(() => {
    setStatus(order.status);
    if (order.status === "DELIVERED" || order.status === "CANCELLED") return;
    const stream = new EventSource(`/api/orders/${order.order_id}/stream`);
    let sequence = 0;
    stream.addEventListener("status", (event: MessageEvent<string>) => {
      const seq = Number(event.lastEventId);
      if (seq <= sequence) return;
      const update = JSON.parse(event.data);
      if (update.order_id !== order.order_id) return;
      sequence = seq;
      setStatus(update.status);
    });
    stream.addEventListener("end", () => stream.close());
    return () => stream.close();
  }, [order.order_id, order.status]);
  return (
    <section aria-label="Order placed" className="rounded-card border-2 border-leaf bg-sage/50 p-4">
      <p className="text-sm font-bold text-leaf-dark">Order placed (simulated)</p>
      <p className="text-lg font-extrabold">{order.restaurant.name} · {inr(order.total_inr)}</p>
      <p className="text-sm text-muted">Status: <b>{status.replaceAll("_", " ").toLowerCase()}</b> · about {order.eta_minutes} min (simulated). No real food is ordered and nobody is charged.</p>
      <Link href={`/orders/${order.order_id}`} className="mt-2 inline-block"><Button variant="secondary">Track this order</Button></Link>
    </section>
  );
}

export function Suggestions({ onPick, disabled }: { onPick: (t: string) => void; disabled: boolean }) {
  const ex = ["Something spicy under ₹300 that arrives in 30 minutes, no peanuts", "Best-rated biryani I can order right now", "Kuch teekha mangao, 300 ke andar, bina moongphali", "What's good for dinner tonight under ₹500?", "Where is my order?"];
  return <div className="stagger flex flex-wrap gap-2" role="group" aria-label="Example requests">{ex.map((t) => <button key={t} type="button" disabled={disabled} onClick={() => onPick(t)} className={cn("min-h-11 rounded-full border border-line bg-paper px-3.5 py-1.5 text-left text-sm font-medium hover:border-leaf/50 disabled:opacity-60")}>{t}</button>)}</div>;
}
