"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Minus, Plus, Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, type GroupView } from "@/lib/api";
import { qk, useGroupLive } from "@/lib/hooks";
import { inr } from "@/lib/format";
import InviteLink from "./InviteLink";
import { Button, Notice } from "./ui";

/** The cart while it is shared: everyone's dishes, live, with the link to hand out. */
export default function SharedCart({ group, onNavigate, replacesOwnCart = false }: { group: GroupView; onNavigate?: (() => void) | undefined; replacesOwnCart?: boolean }) {
  const qc = useQueryClient(); const router = useRouter();
  useGroupLive(group.group_id);
  const reread = () => { void qc.invalidateQueries({ queryKey: qk.activeGroup }); void qc.invalidateQueries({ queryKey: qk.cart }); };
  const act = useMutation({
    mutationFn: (p: { dish_id: string; quantity: number }) => api.put(`/api/groups/${group.group_id}/items`, p), onSettled: reread,
  });
  const checkout = useMutation({
    mutationFn: () => api.post(`/api/groups/${group.group_id}/finalize`),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: qk.cart }); reread(); onNavigate?.(); router.push("/checkout"); },
  });
  const stop = useMutation({ mutationFn: () => api.post(`/api/groups/${group.group_id}/cancel`), onSettled: reread });
  const err = (act.error ?? checkout.error ?? stop.error) as Error | null;
  const friends = group.members.length - 1;
  return (
    <div className={replacesOwnCart ? "flex flex-col" : "flex h-full flex-col"}>
      <div className={replacesOwnCart ? "space-y-4 p-5" : "flex-1 space-y-4 overflow-y-auto p-5"}>
        <div>
          <p className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-leaf"><Users className="size-3.5" aria-hidden />Shared cart · live</p>
          <Link href={`/r/${group.restaurant.restaurant_id}`} onClick={onNavigate} className="block font-display text-lg font-bold hover:underline">{group.restaurant.name}</Link>
          <p className="text-sm text-muted" role="status">{friends === 0 ? "Waiting for friends to join…" : `${friends} friend${friends === 1 ? "" : "s"} joined`}</p>
        </div>
        <InviteLink groupId={group.group_id} expiresAt={group.invite_expires_at} onRenewed={reread} />
        {err && <Notice tone="error" title="That didn't work">{err.message}</Notice>}
        <ul className="space-y-3" aria-live="polite">
          {group.members.map((m, i) => (
            <li key={m.user_id ?? i} className="rounded-xl border border-line p-3">
              <p className="flex justify-between gap-2 text-sm font-bold"><span>{m.is_you ? "You" : m.name}</span><span className="tabular-nums">{inr(m.subtotal_inr)}</span></p>
              {m.items.length === 0 ? <p className="text-sm text-muted">Choosing…</p> : (
                <ul className="mt-1 text-sm">{m.items.map((it) => (
                  <li key={it.dish_id} className="flex items-center justify-between gap-2 py-0.5">
                    <span className="min-w-0 truncate">{it.quantity} × {it.name}</span>
                    {m.is_you && group.status === "open" && <span className="inline-flex shrink-0">
                      <button type="button" aria-label={`Decrease ${it.name}`} disabled={act.isPending} onClick={() => act.mutate({ dish_id: it.dish_id, quantity: it.quantity - 1 })} className="grid size-9 place-items-center rounded-lg hover:bg-sage/70"><Minus className="size-4" aria-hidden /></button>
                      <button type="button" aria-label={`Increase ${it.name}`} disabled={act.isPending || it.quantity >= 25} onClick={() => act.mutate({ dish_id: it.dish_id, quantity: it.quantity + 1 })} className="grid size-9 place-items-center rounded-lg hover:bg-sage/70"><Plus className="size-4" aria-hidden /></button>
                    </span>}
                  </li>))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </div>
      <div className="space-y-2 border-t border-line bg-cream p-5">
        <div className="flex items-center justify-between text-lg font-bold"><span>Total for everyone</span><span className="tabular-nums">{inr(group.total_inr)}</span></div>
        {replacesOwnCart && <p className="text-sm text-muted">Checking out the shared cart replaces your own cart above.</p>}
        <Button className="w-full" onClick={() => checkout.mutate()} loading={checkout.isPending} disabled={group.total_inr === 0}>Checkout for everyone</Button>
        <button type="button" onClick={() => stop.mutate()} className="min-h-11 w-full text-center text-sm font-medium text-muted underline-offset-2 hover:underline">Stop sharing (keeps your own cart as it was)</button>
      </div>
    </div>
  );
}
