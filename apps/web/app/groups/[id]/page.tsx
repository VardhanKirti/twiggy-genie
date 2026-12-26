"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Lock, LogOut, Trash2, Unlock, UserMinus, Users } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import BackLink from "@/components/BackLink";
import InviteLink from "@/components/InviteLink";
import { Button, DietMark, Empty, Modal, Notice, Skeleton } from "@/components/ui";
import { api, type GroupMenu, type GroupView } from "@/lib/api";
import { qk, useGroupLive, useMe } from "@/lib/hooks";
import { BLOCK_LABEL, cn, inr } from "@/lib/format";

export default function GroupPage() {
  const { id } = useParams<{ id: string }>(); const router = useRouter(); const qc = useQueryClient(); const me = useMe();
  const g = useQuery({ queryKey: qk.group(id), enabled: !!me.data, retry: false, refetchInterval: 15_000, queryFn: () => api.get<GroupView>(`/api/groups/${id}`) });
  // Keyed by who is in the group: a new member's diet or allergens can change what is safe for everyone.
  const menu = useQuery({ queryKey: ["group-menu", id, me.data?.user_id, g.data?.members.length], enabled: !!g.data, refetchInterval: 15_000, queryFn: () => api.get<GroupMenu>(`/api/groups/${id}/menu`) });
  const [confirmCancel, setConfirmCancel] = useState(false);

  useGroupLive(me.data ? id : undefined);
  const apply = (d: GroupView) => qc.setQueryData(qk.group(id), d);
  const act = useMutation({ mutationFn: (p: { path: string; method?: "post" | "put" | "del"; body?: unknown }): Promise<unknown> => p.method === "put" ? api.put(p.path, p.body) : p.method === "del" ? api.del(p.path) : api.post(p.path, p.body), onSuccess: (d) => { if (d && typeof d === "object" && "members" in d) apply(d as GroupView); } });
  const setQty = (dish_id: string, quantity: number) => act.mutate({ path: `/api/groups/${id}/items`, method: "put", body: { dish_id, quantity } });
  const finalize = useMutation({ mutationFn: () => api.post(`/api/groups/${id}/finalize`), onSuccess: async () => { await qc.invalidateQueries({ queryKey: qk.cart }); router.push("/checkout"); } });
  const leave = useMutation({ mutationFn: () => api.post(`/api/groups/${id}/leave`), onSuccess: () => router.push("/") });

  if (me.isLoading || g.isLoading) return <Skeleton className="h-64" />;
  if (!me.data) return <Empty icon={<Users />} title="Log in to see this group" action={<Link href={`/login?next=/groups/${id}`}><Button>Log in</Button></Link>} />;
  if (g.isError || !g.data) return <Empty icon={<Users />} title="Group not found" action={<Link href="/"><Button variant="secondary">Back home</Button></Link>}>It may have been cancelled, or you are not a member.</Empty>;
  const d = g.data; const editable = d.status === "open"; const mine = d.members.find((m) => m.is_you)!; const myQty = new Map(mine.items.map((i) => [i.dish_id, i.quantity]));
  const err = (act.error ?? finalize.error ?? leave.error) as Error | null;
  // Every dish is listed, the ones you can add first, so an unavailable menu explains itself instead of looking empty.
  const all = menu.data?.menu ?? [];
  const dishes = [...all].sort((a, b) => Number(b.safe_for_group) - Number(a.safe_for_group));
  const none = all.length > 0 && !all.some((x) => x.safe_for_group);

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_22rem]">
      <div className="min-w-0 space-y-5">
        <header>
          <BackLink href="/orders">All orders</BackLink>
          <p className="text-sm font-semibold text-leaf">Group order · {d.city}</p>
          <h1 className="text-3xl font-extrabold">{d.restaurant.name}</h1>
          <p className="mt-1 text-sm text-muted">Status: <b className={cn(d.status === "open" ? "text-leaf" : "text-ink")}>{d.status}</b> · expires {new Date(d.expires_at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}</p>
        </header>
        <Notice tone="info" title="How group orders stay safe">{d.rule} Other members never see your allergens: a blocked dish just says it isn't safe for everyone.</Notice>
        {err && <Notice tone="error" title="That didn't work">{err.message}</Notice>}

        {d.is_host && (
          <section className="rounded-card border border-line bg-paper p-4" aria-labelledby="inv-h">
            <h2 id="inv-h" className="font-bold">Invite friends</h2>
            <div className="mt-2"><InviteLink groupId={id} expiresAt={d.invite_expires_at} onRenewed={() => void qc.invalidateQueries({ queryKey: qk.group(id) })} /></div>
          </section>
        )}

        <section aria-labelledby="pick-h">
          <h2 id="pick-h" className="text-xl font-bold">Pick your dishes</h2>
          {!editable && <Notice tone="warn" className="mt-2" title={`Ordering is ${d.status === "locked" ? "paused by the host" : d.status}`} />}
          {none && <Notice tone="warn" className="mt-2" title="Nothing on this menu can be added for this group">Each dish below says why. {!d.is_host ? "Ask the host to pick another restaurant, or order separately." : d.members.length > 1 ? "Start a group at another restaurant, or remove the member it doesn't suit." : "Start a group at another restaurant."}</Notice>}
          {menu.isError && !menu.data ? (
            <Notice tone="error" className="mt-2" title="The menu didn't load">{(menu.error as Error).message} <button type="button" onClick={() => void menu.refetch()} className="font-semibold underline">Try again</button></Notice>
          ) : !menu.data ? <Skeleton className="mt-3 h-40" /> : (
            <ul className="mt-3 divide-y divide-line rounded-card border border-line bg-paper">
              {dishes.map((x) => { const q = myQty.get(x.dish_id) ?? 0; return (
                <li key={x.dish_id} className="flex items-center gap-3 p-3">
                  <span className="flex w-14 shrink-0 items-center"><DietMark type={x.veg_type} jain={x.jain_friendly} /></span>
                  <div className="min-w-0 flex-1"><p className="truncate font-semibold">{x.name}</p><p className="text-sm text-muted">{inr(x.price_inr)} · {x.rating.toFixed(1)}★</p></div>
                  {!x.safe_for_group && q === 0 ? (
                    <p className="flex max-w-[45%] items-center gap-1.5 rounded-xl bg-chili-soft px-3 py-2 text-sm font-semibold text-ink"><Ban className="size-4 shrink-0 text-chili" aria-hidden />{x.orderable ? "Not safe for everyone here" : x.blocked_by.map((b) => BLOCK_LABEL[b] ?? b).join(" · ")}</p>
                  ) : <div className="inline-flex items-center rounded-xl border border-line">
                    <button type="button" aria-label={`Fewer ${x.name}`} disabled={!editable || q === 0 || act.isPending} onClick={() => setQty(x.dish_id, q - 1)} className="grid size-11 place-items-center rounded-l-xl hover:bg-sage/70 disabled:opacity-40">−</button>
                    <span className="min-w-8 text-center text-sm font-bold" aria-label={`${q} selected`}>{q}</span>
                    <button type="button" aria-label={`More ${x.name}`} disabled={!editable || q >= 25 || act.isPending} onClick={() => setQty(x.dish_id, q + 1)} className="grid size-11 place-items-center rounded-r-xl hover:bg-sage/70 disabled:opacity-40">+</button>
                  </div>}
                </li>); })}
            </ul>
          )}
        </section>
      </div>

      <aside className="space-y-4 lg:sticky lg:top-24 lg:self-start" aria-label="Group summary">
        <section className="rounded-card border border-line bg-paper p-5 shadow-card" aria-labelledby="who-h">
          <h2 id="who-h" className="text-lg font-bold">Who's ordering ({d.members.length}/{d.max_members})</h2>
          <ul className="mt-3 space-y-4">
            {d.members.map((m, i) => (
              <li key={m.user_id ?? i}>
                <div className="flex items-center justify-between gap-2"><p className="font-semibold">{m.name}{m.is_you && " (you)"}{m.is_host && <span className="ml-1.5 rounded bg-sage px-1.5 text-[11px] font-bold uppercase text-leaf-dark">Host</span>}</p>
                  <p className="text-sm font-bold tabular-nums">{inr(m.subtotal_inr)}</p></div>
                {m.items.length === 0 ? <p className="text-sm text-muted">Nothing yet</p> : <ul className="text-sm text-muted">{m.items.map((it) => <li key={it.dish_id}>{it.quantity} × {it.name}</li>)}</ul>}
                {d.is_host && !m.is_host && m.user_id && editable && <button type="button" onClick={() => act.mutate({ path: `/api/groups/${id}/members/${m.user_id}`, method: "del" })} className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-chili hover:underline"><UserMinus className="size-3.5" aria-hidden />Remove {m.name}</button>}
              </li>))}
          </ul>
          <p className="mt-4 flex justify-between border-t border-line pt-3 text-lg font-extrabold"><span>Group total</span><span className="tabular-nums">{inr(d.total_inr)}</span></p>
          <p className="mt-1 text-xs text-muted">Shown per person for splitting. Simulated payment: nobody is charged.</p>
        </section>

        {d.is_host ? (
          <div className="space-y-2">
            {d.status === "placed" ? <Link href={`/orders/${d.order_id}`}><Button className="w-full">Track the order</Button></Link>
              : d.status === "checkout" ? <Link href="/checkout"><Button className="w-full">Continue to checkout</Button></Link>
              : <Button className="w-full" onClick={() => finalize.mutate()} loading={finalize.isPending} disabled={d.total_inr === 0 || !["open", "locked"].includes(d.status)}>Finalize &amp; go to checkout</Button>}
            {["open", "locked"].includes(d.status) && <p className="text-xs text-muted">This replaces anything currently in your cart. You still review and approve the order yourself.</p>}
            {["open", "locked"].includes(d.status) && <Button variant="secondary" className="w-full" onClick={() => act.mutate({ path: `/api/groups/${id}/${d.status === "open" ? "lock" : "unlock"}` })}>{d.status === "open" ? <><Lock className="size-4" aria-hidden />Pause ordering</> : <><Unlock className="size-4" aria-hidden />Resume ordering</>}</Button>}
            {!["placed", "cancelled"].includes(d.status) && <Button variant="ghost" className="w-full text-chili" onClick={() => setConfirmCancel(true)}><Trash2 className="size-4" aria-hidden />Cancel group order</Button>}
          </div>
        ) : (
          <div className="space-y-2">
            {d.status === "placed" && <Notice tone="ok" title="The host placed the order" />}
            {!["placed", "cancelled"].includes(d.status) && <Button variant="secondary" className="w-full" onClick={() => leave.mutate()} loading={leave.isPending}><LogOut className="size-4" aria-hidden />Leave group</Button>}
          </div>
        )}
      </aside>

      <Modal open={confirmCancel} onClose={() => setConfirmCancel(false)} title="Cancel group order?">
        <div className="p-6"><h2 className="text-xl font-bold">Cancel the group order?</h2><p className="mt-2 text-sm text-muted">Everyone's selections will be closed. Nothing has been ordered yet.</p>
          <div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={() => setConfirmCancel(false)}>Keep it</Button><Button variant="danger" onClick={() => { setConfirmCancel(false); act.mutate({ path: `/api/groups/${id}/cancel` }); }}>Cancel group</Button></div></div>
      </Modal>
    </div>
  );
}
