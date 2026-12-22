"use client";
import { Ban, Check, Clock, Plus, Star } from "lucide-react";
import { useState } from "react";
import { ApiError, allergenLabel, type Dish, type MenuDish } from "@/lib/api";
import { useCartMutation } from "@/lib/hooks";
import { BLOCK_LABEL, cn, inr } from "@/lib/format";
import { useCartUi } from "@/app/providers";
import { Button, DietMark, Modal, Notice, Spice } from "./ui";

/** Adds a dish through the same policy-checked tool as MCP. Switching restaurants needs an explicit "start a new cart" decision. */
export default function DishCard({ dish, restaurantName, restaurantId, loggedIn, onNeedLogin, reasons }: { reasons?: string[]; dish: Dish | MenuDish; restaurantName: string; restaurantId: string; loggedIn: boolean; onNeedLogin: () => void }) {
  const mut = useCartMutation(); const { setOpen } = useCartUi();
  const [added, setAdded] = useState(false); const [swap, setSwap] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  const blocked = "orderable" in dish && !dish.orderable ? dish.blocked_by : [];

  const add = () => {
    if (!loggedIn) return onNeedLogin();
    setMsg(null);
    mut.mutate({ tool: "add_to_cart", args: { dish_id: dish.dish_id, quantity: 1, restaurant_id: restaurantId } }, {
      onSuccess: () => { setAdded(true); setTimeout(() => setAdded(false), 1600); },
      onError: (e) => { if (e instanceof ApiError && e.code === "MULTI_RESTAURANT_CART") setSwap(true); else setMsg(e.message); },
    });
  };
  const startNew = async () => {
    setSwap(false);
    try { await mut.mutateAsync({ tool: "clear_cart", args: {} }); await mut.mutateAsync({ tool: "add_to_cart", args: { dish_id: dish.dish_id, quantity: 1, restaurant_id: restaurantId } }); setAdded(true); setTimeout(() => setAdded(false), 1600); }
    catch (e) { setMsg((e as Error).message); }
  };

  return (
    <article className={cn("flex flex-col rounded-card border bg-paper p-4 shadow-card", blocked.length ? "border-line opacity-90" : "border-line")} aria-labelledby={`d-${dish.dish_id}`}>
      <div className="flex items-start gap-2">
        <DietMark type={dish.veg_type} jain={dish.jain_friendly} />
        <h3 id={`d-${dish.dish_id}`} className="min-w-0 flex-1 text-base font-bold leading-snug">{dish.name}</h3>
        <p className="font-bold tabular-nums">{inr(dish.price_inr)}</p>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
        <span className="inline-flex items-center gap-1"><Star className="size-3.5 fill-saffron text-saffron" aria-hidden />{dish.rating.toFixed(1)}<span className="sr-only"> out of 5</span></span>
        {dish.eta_minutes != null && <span className="inline-flex items-center gap-1" title="Simulated estimate: prep time + travel time"><Clock className="size-3.5" aria-hidden />~{dish.eta_minutes} min</span>}
        <Spice level={dish.spice_level} />
      </div>
      {dish.allergens.length > 0 && <p className="mt-2 text-xs text-muted">Contains: {dish.allergens.map(allergenLabel).join(", ")}</p>}
      {reasons && reasons.length > 0 && <ul className="mt-2 flex flex-wrap gap-1.5">{reasons.map((x) => <li key={x} className="rounded-full bg-saffron-soft px-2 py-0.5 text-xs font-medium text-ink">{x}</li>)}</ul>}
      <div className="mt-auto pt-4">
        {blocked.length > 0 ? (
          <p className="flex items-center gap-1.5 rounded-xl bg-chili-soft px-3 py-2 text-sm font-semibold text-ink"><Ban className="size-4 text-chili" aria-hidden />{blocked.map((b) => BLOCK_LABEL[b] ?? b).join(" · ")}</p>
        ) : (
          <Button variant={added ? "secondary" : "primary"} className="w-full" onClick={add} loading={mut.isPending && !swap} aria-label={`Add ${dish.name} to cart`}>
            {added ? <><Check className="size-4" aria-hidden />Added</> : <><Plus className="size-4" aria-hidden />Add</>}
          </Button>
        )}
        {msg && <Notice tone="error" className="mt-2">{msg}</Notice>}
      </div>
      <Modal open={swap} onClose={() => setSwap(false)} title="Start a new cart?">
        <div className="p-6">
          <h2 className="text-xl font-bold">Start a new cart?</h2>
          <p className="mt-2 text-sm text-muted">A cart can hold dishes from one restaurant. Adding <b>{dish.name}</b> from {restaurantName} will empty your current cart.</p>
          <div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={() => setSwap(false)}>Keep current cart</Button><Button onClick={startNew}>Start new cart</Button></div>
        </div>
      </Modal>
      {added && <span className="sr-only" role="status">{dish.name} added to cart. <button onClick={() => setOpen(true)}>Open cart</button></span>}
    </article>
  );
}
