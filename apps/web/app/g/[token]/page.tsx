"use client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Button, Empty, Notice, Skeleton } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { useMe } from "@/lib/hooks";

interface Preview { group_id: string; restaurant: { name: string; cuisine: string }; host_name: string; city: string; member_count: number; status: string; already_member: boolean }

export default function JoinGroup() {
  const { token } = useParams<{ token: string }>(); const router = useRouter(); const me = useMe();
  const q = useQuery({ queryKey: ["join", token], enabled: !!me.data, retry: false, queryFn: () => api.get<Preview>(`/api/groups/join/${token}`) });
  const join = useMutation({ mutationFn: () => api.post<{ group_id: string }>(`/api/groups/join/${token}`), onSuccess: (r) => router.push(`/groups/${r.group_id}`) });
  if (me.isLoading) return <Skeleton className="h-48" />;
  if (!me.data) return <Empty icon={<Users />} title="You've been invited to a group order" action={<div className="flex gap-2"><Link href={`/login?next=/g/${token}`}><Button>Log in</Button></Link><Link href={`/signup?next=/g/${token}`}><Button variant="secondary">Sign up</Button></Link></div>}>Log in so we can check every dish against your own diet and allergens.</Empty>;
  if (q.isLoading) return <Skeleton className="h-48" />;
  if (q.isError) return <Empty icon={<Users />} title="This invite isn't valid" action={<Link href="/"><Button variant="secondary">Back home</Button></Link>}>{(q.error as ApiError).message}</Empty>;
  const g = q.data!; const open = g.status === "open";
  return (
    <div className="mx-auto max-w-lg space-y-4">
      <h1 className="text-3xl font-extrabold">Join {g.host_name}'s group order</h1>
      <div className="rounded-card border border-line bg-paper p-5 shadow-card">
        <p className="text-lg font-bold">{g.restaurant.name}</p><p className="text-sm text-muted">{g.restaurant.cuisine} · {g.city} · {g.member_count} {g.member_count === 1 ? "person" : "people"} so far</p>
        <p className="mt-3 rounded-xl bg-sage/60 p-3 text-sm">Every dish in a group order must be safe for <b>everyone</b>, so we check each one against your diet and allergens too. Other members never see your allergens. The host checks out for the whole group. Payment and delivery are simulated.</p>
        {!open && <Notice tone="warn" className="mt-3" title={g.status === "link_expired" ? "This invite link has expired" : `This group is ${g.status}`}>{g.status === "link_expired" ? "Links work for 15 minutes. Ask your friend for a new one." : "You can't join it any more."}</Notice>}
        {join.isError && <Notice tone="error" className="mt-3" title="Couldn't join">{(join.error as Error).message}</Notice>}
        <Button className="mt-4 w-full" loading={join.isPending} disabled={!open && !g.already_member} onClick={() => (g.already_member ? router.push(`/groups/${g.group_id}`) : join.mutate())}>{g.already_member ? "Open group" : "Join group order"}</Button>
      </div>
    </div>
  );
}
