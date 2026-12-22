"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Bike, MapPin, PartyPopper, Wifi, WifiOff } from "lucide-react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import OrderTimeline from "@/components/OrderTimeline";
import { Button, Empty, Modal, Notice, Skeleton } from "@/components/ui";
import { ApiError, api, type Order } from "@/lib/api";
import { qk, useMe } from "@/lib/hooks";
import { STATUS_LABEL, inr, when } from "@/lib/format";

function Tracking() {
  const { id } = useParams<{ id: string }>(); const placed = useSearchParams().get("placed") === "1";
  const me = useMe(); const qc = useQueryClient();
  const q = useQuery({ queryKey: qk.order(id), enabled: !!me.data, queryFn: () => api.tool<Order>("track_order", { order_id: id }), refetchInterval: (s) => (s.state.data && ["DELIVERED", "CANCELLED"].includes(s.state.data.status) ? false : 15_000), retry: false });
  const [live, setLive] = useState<"connecting" | "live" | "offline">("connecting"); const seen = useRef(new Set<string>());
  const [confirm, setConfirm] = useState(false); const [cErr, setCErr] = useState<string | null>(null); const [cBusy, setCBusy] = useState(false);
  const o = q.data; const terminal = !!o && ["DELIVERED", "CANCELLED"].includes(o.status);

  // Live updates over SSE. Events carry a sequence id (duplicates are ignored); every event triggers an authoritative re-fetch, so the UI never trusts the stream alone.
  useEffect(() => {
    if (!me.data || terminal) return;
    const es = new EventSource(`/api/orders/${id}/stream`);
    es.onopen = () => setLive("live");
    es.addEventListener("status", (e) => {
      const key = (e as MessageEvent).lastEventId; if (key && seen.current.has(key)) return; if (key) seen.current.add(key);
      void qc.invalidateQueries({ queryKey: qk.order(id) });
    });
    es.addEventListener("end", () => { es.close(); setLive("offline"); void qc.invalidateQueries({ queryKey: qk.order(id) }); void qc.invalidateQueries({ queryKey: qk.orders }); });
    es.onerror = () => setLive("connecting"); // EventSource reconnects by itself and resumes from Last-Event-ID
    return () => es.close();
  }, [id, me.data, terminal, qc]);

  const cancel = async () => {
    setCBusy(true); setCErr(null);
    try { await api.tool("cancel_order", { order_id: id }); setConfirm(false); await qc.invalidateQueries({ queryKey: qk.order(id) }); await qc.invalidateQueries({ queryKey: qk.orders }); }
    catch (e) { setCErr((e as ApiError).message); } finally { setCBusy(false); }
  };

  if (me.isLoading || q.isLoading) return <div className="mx-auto max-w-2xl space-y-3"><Skeleton className="h-24" /><Skeleton className="h-80" /></div>;
  if (!me.data) return <Empty icon={<Bike />} title="Log in to track orders" action={<Link href={`/login?next=/orders/${id}`}><Button>Log in</Button></Link>} />;
  if (q.isError || !o) return <Empty icon={<Bike />} title="Order not found" action={<Link href="/orders"><Button variant="secondary">All orders</Button></Link>}>{(q.error as Error | null)?.message ?? "It may belong to another account."}</Empty>;

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <Link href="/orders" className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-leaf hover:underline"><ArrowLeft className="size-4" aria-hidden />All orders</Link>
      {placed && o.status === "PLACED" && <Notice tone="ok" title="Order placed"><span className="inline-flex items-center gap-1"><PartyPopper className="size-4" aria-hidden />The restaurant will accept it shortly. This is a simulated order.</span></Notice>}

      <section className="rounded-card border border-line bg-paper p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><p className="text-sm text-muted">{o.restaurant.name}</p><h1 className="text-3xl font-extrabold" aria-live="polite">{STATUS_LABEL[o.status]}</h1></div>
          {!terminal && <p className="rounded-2xl bg-saffron-soft px-4 py-2 text-center"><span className="block text-2xl font-extrabold leading-none">{o.minutes_remaining}<span className="text-sm font-bold"> min</span></span><span className="text-[11px] font-semibold uppercase tracking-wide">estimated · simulated</span></p>}
        </div>
        {!terminal && <p className="mt-2 flex items-center gap-1.5 text-xs text-muted" role="status">{live === "live" ? <><Wifi className="size-3.5 text-leaf" aria-hidden />Live updates on</> : <><WifiOff className="size-3.5" aria-hidden />Reconnecting… showing the latest known status</>}</p>}
        <div className="mt-6"><OrderTimeline order={o} /></div>
      </section>

      <section className="rounded-card border border-line bg-paper p-5 shadow-card">
        <h2 className="text-lg font-bold">Order details</h2>
        <ul className="mt-2 divide-y divide-line text-sm">{o.items.map((i) => <li key={i.dish_id} className="flex justify-between py-2"><span>{i.quantity} × {i.name}</span><span className="tabular-nums">{inr(i.unit_price_inr * i.quantity)}</span></li>)}</ul>
        <p className="mt-2 flex justify-between border-t border-line pt-2 font-extrabold"><span>Total</span><span className="tabular-nums">{inr(o.total_inr)}</span></p>
        <p className="mt-3 flex items-start gap-2 text-sm text-muted"><MapPin className="mt-0.5 size-4 shrink-0" aria-hidden />{o.delivery.address}, {o.delivery.city}</p>
        <p className="mt-1 text-xs text-muted">Placed {when(o.placed_at)} · Order {o.order_id}</p>
        <p className="mt-3 rounded-xl bg-sage/60 p-3 text-xs text-muted">{o.simulated.note}</p>
      </section>

      {o.cancellable && <Button variant="danger" className="w-full" onClick={() => setConfirm(true)}>Cancel order</Button>}
      {!o.cancellable && !terminal && <p className="text-center text-sm text-muted">The kitchen has started, so this order can no longer be cancelled.</p>}

      <Modal open={confirm} onClose={() => setConfirm(false)} title="Cancel this order?">
        <div className="p-6"><h2 className="text-xl font-bold">Cancel this order?</h2><p className="mt-2 text-sm text-muted">The restaurant hasn't started cooking yet, so it can still be cancelled. This can't be undone.</p>
          {cErr && <Notice tone="error" className="mt-3">{cErr}</Notice>}
          <div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={() => setConfirm(false)}>Keep order</Button><Button variant="danger" loading={cBusy} onClick={cancel}>Yes, cancel</Button></div></div>
      </Modal>
    </div>
  );
}
export default function Page() { return <Suspense><Tracking /></Suspense>; }
