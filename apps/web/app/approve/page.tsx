"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import { Button, Empty, Notice, Skeleton } from "@/components/ui";
import { api } from "@/lib/api";
import { useMe } from "@/lib/hooks";
import { inr } from "@/lib/format";

interface Approval { id: string; restaurant: string; items: { name: string; quantity: number; line_total_inr: number }[]; total_inr: number; reasons: string[]; approved: boolean }
const WHY: Record<string, string> = { high_value: "The total is above ₹2,000.", default_budget: "The total is above your usual budget." };

export default function Approve() {
  const me = useMe();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["approvals"], enabled: !!me.data, refetchInterval: 4000, queryFn: () => api.get<{ approvals: Approval[] }>("/api/approvals").then((r) => r.approvals) });
  const approve = useMutation({ mutationFn: (id: string) => api.post(`/api/approvals/${id}`), onSettled: () => qc.invalidateQueries({ queryKey: ["approvals"] }) });
  if (me.isLoading) return <Skeleton className="h-40" />;
  if (!me.data) return <Empty icon={<ShieldCheck />} title="Log in to approve an order" action={<Link href="/login?next=/approve"><Button>Log in</Button></Link>} />;
  return (
    <div className="mx-auto max-w-xl">
      <h1 className="text-3xl font-extrabold">Approve an order</h1>
      <p className="mt-2 text-muted">Your assistant cannot approve these for you. Nothing is ordered until you tap Approve and the assistant then places it.</p>
      {(q.isError || approve.isError) && <Notice tone="error" title="That didn't work">{((q.error ?? approve.error) as Error).message}</Notice>}
      {q.isLoading && <Skeleton className="mt-5 h-32" />}
      {q.data?.length === 0 && <Empty icon={<ShieldCheck />} title="Nothing is waiting for you">Orders that need your approval appear here.</Empty>}
      {q.data?.map((a) => (
        <article key={a.id} className="mt-5 rounded-card border border-line bg-paper p-4">
          <h2 className="font-bold">{a.restaurant}</h2>
          <ul className="mt-2 space-y-1 text-sm">{a.items.map((i) => <li key={i.name} className="flex justify-between gap-3"><span>{i.quantity} × {i.name}</span><span>{inr(i.line_total_inr)}</span></li>)}</ul>
          <p className="mt-3 flex justify-between font-extrabold"><span>Total</span><span>{inr(a.total_inr)}</span></p>
          <ul className="mt-2 text-sm text-muted">{a.reasons.map((r) => <li key={r}>{WHY[r] ?? r}</li>)}</ul>
          {a.approved
            ? <Notice tone="ok" title="Approved">Go back to your assistant and ask it to place the order.</Notice>
            : <Button className="mt-4 w-full" disabled={approve.isPending} onClick={() => approve.mutate(a.id)}>Approve {inr(a.total_inr)}</Button>}
        </article>
      ))}
    </div>
  );
}
