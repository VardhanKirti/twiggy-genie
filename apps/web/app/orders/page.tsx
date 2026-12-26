"use client";
import { useQuery } from "@tanstack/react-query";
import { History, ChevronRight, Users } from "lucide-react";
import Link from "next/link";
import { Button, Empty, Notice, Skeleton } from "@/components/ui";
import { api, type GroupSummary } from "@/lib/api";
import { qk, useMe, useOrders } from "@/lib/hooks";
import { STATUS_LABEL, cn, inr, when } from "@/lib/format";

export default function Orders() {
  const me = useMe(); const orders = useOrders(!!me.data);
  const groups = useQuery({ queryKey: qk.groups, enabled: !!me.data, queryFn: () => api.get<{ groups: GroupSummary[] }>("/api/groups").then((r) => r.groups) });
  if (me.isLoading) return <Skeleton className="h-40" />;
  if (!me.data) return <Empty icon={<History />} title="Log in to see your orders" action={<Link href="/login?next=/orders"><Button>Log in</Button></Link>} />;
  return (
    <div className="mx-auto max-w-3xl">
      {groups.data && groups.data.length > 0 && (
        <section aria-labelledby="grp-h" className="mb-8">
          <h2 id="grp-h" className="flex items-center gap-2 text-xl font-bold"><Users className="size-5 text-leaf" aria-hidden />Group orders</h2>
          <ul className="stagger mt-3 space-y-2">{groups.data.map((g) => (
            <li key={g.group_id}><Link href={`/groups/${g.group_id}`} className="flex items-center justify-between gap-3 rounded-card border border-line bg-paper p-4 hover:border-leaf/40">
              <span><span className="block font-bold">{g.restaurant}</span><span className="text-sm text-muted">{g.is_host ? "You host" : "You joined"} · {g.member_count} {g.member_count === 1 ? "person" : "people"}</span></span>
              <span className="rounded-full bg-saffron-soft px-3 py-1 text-xs font-bold capitalize">{g.status}</span></Link></li>))}</ul>
        </section>
      )}
      <h1 className="text-3xl font-extrabold">Your orders</h1>
      <div className="stagger mt-5 space-y-3">
        {orders.isLoading && <><Skeleton className="h-24" /><Skeleton className="h-24" /></>}
        {orders.isError && <Notice tone="error" title="Couldn't load your orders">{(orders.error as Error).message}</Notice>}
        {orders.data?.length === 0 && <Empty icon={<History />} title="No orders yet" action={<Link href="/"><Button>Find something to eat</Button></Link>}>Orders you place will appear here with live tracking.</Empty>}
        {orders.data?.map((o) => (
          <Link key={o.order_id} href={`/orders/${o.order_id}`} className="flex items-center gap-4 rounded-card border border-line bg-paper p-4 shadow-card transition hover:-translate-y-0.5 hover:border-leaf/40 hover:shadow-lg">
            <div className="min-w-0 flex-1">
              <p className="truncate font-bold">{o.restaurant.name}</p>
              <p className="truncate text-sm text-muted">{o.items.map((i) => `${i.quantity}× ${i.name}`).join(", ")}</p>
              <p className="mt-1 text-xs text-muted">{when(o.placed_at)} · {inr(o.total_inr)}</p>
            </div>
            <span className={cn("shrink-0 rounded-full px-3 py-1 text-xs font-bold", o.status === "DELIVERED" ? "bg-sage text-leaf-dark" : o.status === "CANCELLED" ? "bg-chili-soft text-chili" : "bg-saffron-soft text-ink")}>{STATUS_LABEL[o.status]}</span>
            <ChevronRight className="size-5 text-muted" aria-hidden />
          </Link>
        ))}
      </div>
    </div>
  );
}
