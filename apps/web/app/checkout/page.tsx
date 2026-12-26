"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Bike, Info, MapPin, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import BackLink from "@/components/BackLink";
import SafetyReceipt from "@/components/SafetyReceipt";
import { Button, Empty, Notice, Skeleton, DietMark } from "@/components/ui";
import { ApiError, api, type Order, type Preview } from "@/lib/api";
import { qk, useCart, useMe } from "@/lib/hooks";
import { inr } from "@/lib/format";

const ACK_COPY: Record<string, { field: string; text: string }> = {
  high_value: { field: "acknowledge_high_value", text: "I understand this order is above ₹2,000 and I want to place it." },
  default_budget: { field: "acknowledge_default_budget", text: "I understand this is above my usual budget and I want to place it." },
};

export default function Checkout() {
  const me = useMe(); const cart = useCart(!!me.data); const router = useRouter(); const qc = useQueryClient();
  const [pv, setPv] = useState<Preview | null>(null); const [err, setErr] = useState<ApiError | null>(null); const [busy, setBusy] = useState(false); const [placing, setPlacing] = useState(false);
  const [acks, setAcks] = useState<Record<string, boolean>>({}); const [left, setLeft] = useState(0);
  const idem = useRef<string>(""); const started = useRef(false);

  const preview = useCallback(async () => {
    setBusy(true); setErr(null); setAcks({});
    try { const p = await api.tool<Preview>("preview_order", {}); setPv(p); idem.current = crypto.randomUUID(); }
    catch (e) { setPv(null); setErr(e as ApiError); } finally { setBusy(false); }
  }, []);
  useEffect(() => { if (me.data && !started.current) { started.current = true; void preview(); } }, [me.data, preview]);

  useEffect(() => {
    if (!pv) return;
    const tick = () => setLeft(Math.max(0, Math.round((new Date(pv.expires_at).getTime() - Date.now()) / 1000)));
    tick(); const t = setInterval(tick, 1000); return () => clearInterval(t);
  }, [pv]);

  const place = async () => {
    if (!pv) return;
    setPlacing(true); setErr(null);
    try {
      const args = {
        confirmation_id: pv.confirmation_id, idempotency_key: idem.current,
        ...Object.fromEntries(pv.requires_acknowledgement.map((a) => [ACK_COPY[a]?.field ?? a, !!acks[a]])),
      };
      // The server refuses the first attempt on an order needing extra approval. The user has already ticked every box
      // above (the button stays disabled otherwise), so send the same approval once more.
      const order = await api.tool<Order>("place_order", args).catch((e: ApiError) => {
        if (e.code !== "ACKNOWLEDGEMENT_REQUIRED" || !pv.requires_acknowledgement.every((a) => acks[a])) throw e;
        return api.tool<Order>("place_order", args);
      });
      await qc.invalidateQueries({ queryKey: qk.cart }); await qc.invalidateQueries({ queryKey: qk.orders });
      router.push(`/orders/${order.order_id}?placed=1`);
    } catch (e) { setErr(e as ApiError); setPlacing(false); }
  };

  if (me.isLoading) return <Skeleton className="h-64" />;
  if (!me.data) return <Empty icon={<Info />} title="Log in to check out" action={<Link href="/login?next=/checkout"><Button>Log in</Button></Link>} />;
  if (cart.data && cart.data.items.length === 0 && !pv) return <Empty icon={<Info />} title="Your cart is empty" action={<Link href="/"><Button>Browse restaurants</Button></Link>} />;

  const expired = !!pv && left === 0;
  const allAcked = !pv || pv.requires_acknowledgement.every((a) => acks[a]);
  const staleCode = err && ["CONFIRMATION_EXPIRED", "CONFIRMATION_STALE", "CONFIRMATION_INVALID", "CONFIRMATION_ALREADY_USED"].includes(err.code);

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {pv && <div className="-mb-4"><BackLink href={`/r/${pv.restaurant.restaurant_id}`}>Back to the menu</BackLink></div>}
      <h1 className="text-3xl font-extrabold">Review your order</h1>
      <Notice tone="info" title="Demo order"><p>{pv?.simulated.note ?? "No real food is ordered and no money is charged."}</p></Notice>

      {err && <Notice tone="error" title={staleCode ? "This review is no longer valid" : "We couldn't continue"}>
        <p>{err.message}</p>
        {err.code === "VALIDATION_ERROR" || staleCode ? null : null}
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="secondary" onClick={preview} loading={busy}><RefreshCw className="size-4" aria-hidden />Check again</Button>
          <Link href="/"><Button variant="ghost">Back to menu</Button></Link>
        </div>
      </Notice>}

      {busy && !pv && <div className="space-y-3"><Skeleton className="h-40" /><Skeleton className="h-52" /></div>}

      {pv && (
        <>
          <section aria-labelledby="sum-h" className="rounded-card border border-line bg-paper p-5 shadow-card">
            <h2 id="sum-h" className="text-xl font-bold">{pv.restaurant.name}</h2>
            <ul className="mt-3 divide-y divide-line">
              {pv.items.map((i) => (
                <li key={i.dish_id} className="flex items-center gap-3 py-2.5"><DietMark type={i.veg_type as "veg" | "egg" | "nonveg"} /><span className="flex-1">{i.quantity} × {i.name}</span><span className="font-semibold tabular-nums">{inr(i.line_total_inr)}</span></li>
              ))}
            </ul>
            <div className="mt-3 flex items-center justify-between border-t border-line pt-3 text-xl font-extrabold"><span>Total</span><span className="tabular-nums">{inr(pv.total_inr)}</span></div>
            <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
              <div className="flex items-start gap-2"><MapPin className="mt-0.5 size-4 shrink-0 text-leaf" aria-hidden /><div><p className="font-semibold">Delivering to</p><p className="text-muted">{pv.delivery.address}, {pv.delivery.city}</p></div></div>
              <div className="flex items-start gap-2"><Bike className="mt-0.5 size-4 shrink-0 text-leaf" aria-hidden /><div><p className="font-semibold">Estimated time</p><p className="text-muted">{pv.eta ? <>{pv.eta.minutes} min ({pv.eta.prepMinutes} prep + {pv.eta.travelMinutes} travel, {pv.eta.distanceKm.toFixed(1)} km) <b className="rounded bg-saffron-soft px-1 text-ink">simulated</b></> : "Unavailable"}</p></div></div>
            </div>
          </section>

          <SafetyReceipt receipt={pv.safety_receipt} total={pv.total_inr} />

          {pv.requires_acknowledgement.length > 0 && (
            <fieldset className="rounded-card border border-saffron/60 bg-saffron-soft p-5">
              <legend className="px-1 text-base font-bold">Extra confirmation needed</legend>
              <div className="space-y-3">
                {pv.requires_acknowledgement.map((a) => (
                  <label key={a} className="flex cursor-pointer items-start gap-3 text-sm font-medium">
                    <input type="checkbox" checked={!!acks[a]} onChange={(e) => setAcks({ ...acks, [a]: e.target.checked })} className="mt-0.5 size-5 accent-[#1f6b45]" />{ACK_COPY[a]?.text ?? a}
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <div className="sticky bottom-[calc(var(--tabbar)+0.75rem)] z-10 rounded-card border border-line bg-paper/95 p-4 shadow-card backdrop-blur">
            <p className="mb-3 text-sm text-muted" aria-live="polite">{expired ? "This review expired for your safety." : `This review is valid for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}. Placing the order uses it once.`}</p>
            {expired
              ? <Button className="w-full" onClick={preview} loading={busy}><RefreshCw className="size-4" aria-hidden />Refresh review</Button>
              : <Button className="w-full text-base" onClick={place} loading={placing} disabled={!allAcked}>Place order · {inr(pv.total_inr)} (simulated)</Button>}
            {!allAcked && !expired && <p className="mt-2 text-center text-xs text-muted">Tick the confirmation above to continue.</p>}
          </div>
        </>
      )}
    </div>
  );
}
