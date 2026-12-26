"use client";
import { Ban, Clock, Minus, Plus, Star, Trash2 } from "lucide-react";
import { useState } from "react";
import { ApiError, allergenLabel, type Dish, type MenuDish, type SearchResult } from "@/lib/api";
import { useActiveGroup, useCart, useCartMutation, useDishQuantity } from "@/lib/hooks";
import { BLOCK_LABEL, cn, inr } from "@/lib/format";
import { Button, DietMark, Modal, Notice, Spice } from "./ui";

/** Adds a dish through the same policy-checked tool as MCP. Switching restaurants needs an explicit "start a new cart" decision. */
export default function DishCard({ dish, restaurantName, restaurantId, loggedIn, onNeedLogin, reasons, limits }: { limits?: SearchResult["order_limits"]; reasons?: string[]; dish: Dish | MenuDish; restaurantName: string; restaurantId: string; loggedIn: boolean; onNeedLogin: () => void }) {
  const mut = useCartMutation();
  const cart = useCart(loggedIn); const shared = useActiveGroup(loggedIn).data;
  const { quantity, decrease, decreasing, error: decreaseError } = useDishQuantity(dish.dish_id, restaurantId, cart.data, shared);
  const [swap, setSwap] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  const blocked = "orderable" in dish && !dish.orderable ? dish.blocked_by : [];

  const args = { ...limits, dish_id: dish.dish_id, quantity: 1, restaurant_id: restaurantId };
  // The stepper appears the moment the button is pressed. It says "Adding…" until the server agrees, and goes away if it refuses.
  const adding = mut.isPending && !swap;
  const add = () => {
    if (!loggedIn) return onNeedLogin();
    setMsg(null);
    mut.mutate({ tool: "add_to_cart", args }, {
      onError: (e) => { if (e instanceof ApiError && e.code === "MULTI_RESTAURANT_CART") setSwap(true); else setMsg(e.message); },
    });
  };
  const startNew = async () => {
    setSwap(false);
    if (!cart.data?.items.length) { add(); return; }
    try {
      await mut.mutateAsync({ tool: "switch_restaurant", args: { ...args, expected_version: cart.data.version } });
    }
    catch (e) { setMsg((e as Error).message); }
  };

  return (
    <article className={cn("flex flex-col rounded-card border border-line bg-paper p-4 shadow-card transition", blocked.length ? "opacity-90" : "hover:border-leaf/40 hover:shadow-lg")} aria-labelledby={`d-${dish.dish_id}`}>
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
        ) : quantity > 0 || adding ? (
          <div className="flex items-center justify-between rounded-xl border-2 border-leaf bg-sage/40">
            <button type="button" aria-label={`Remove one ${dish.name}`} className="grid h-11 w-14 place-items-center rounded-l-lg hover:bg-sage disabled:opacity-40" disabled={mut.isPending || decreasing} onClick={decrease}>
              {quantity === 1 ? <Trash2 className="size-4" aria-hidden /> : <Minus className="size-4" aria-hidden />}
            </button>
            <span className="text-sm font-bold text-leaf-dark" aria-live="polite"><span key={quantity} className="pop inline-block">{adding && quantity === 0 ? "Adding…" : `${quantity} in cart`}</span></span>
            <button type="button" aria-label={`Add ${dish.name} to cart`} className="grid h-11 w-14 place-items-center rounded-r-lg hover:bg-sage disabled:opacity-40" disabled={mut.isPending || decreasing || quantity >= 25} onClick={add}>
              <Plus className="size-4" aria-hidden />
            </button>
          </div>
        ) : (
          <Button className="w-full" onClick={add} loading={mut.isPending && !swap} aria-label={`Add ${dish.name} to cart`}>
            <Plus className="size-4" aria-hidden />Add
          </Button>
        )}
        {(msg ?? decreaseError) && <Notice tone="error" className="mt-2">{msg ?? decreaseError}</Notice>}
      </div>
      <Modal open={swap} onClose={() => setSwap(false)} title="Start a new cart?">
        <div className="p-6">
          <h2 className="text-xl font-bold">Start a new cart?</h2>
          <p className="mt-2 text-sm text-muted">A cart can hold dishes from one restaurant. Adding <b>{dish.name}</b> from {restaurantName} will empty your current cart.</p>
          <div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={() => setSwap(false)}>Keep current cart</Button><Button onClick={startNew}>Start new cart</Button></div>
        </div>
      </Modal>
    </article>
  );
}
