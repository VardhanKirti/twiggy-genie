"use client";
import { useQuery } from "@tanstack/react-query";
import { Plug } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { ApiError, api } from "@/lib/api";
import { useMe } from "@/lib/hooks";
import { Button, Empty, Notice, Skeleton } from "./ui";

interface Request { client_name: string; redirect_host: string; account: { name: string; email: string } }

/** "Allow this assistant to order for you?" The decision is made here, by the signed-in person, never by the assistant. */
export default function ConsentForm() {
  const handle = useSearchParams().get("request") ?? "";
  const me = useMe();
  const req = useQuery({ queryKey: ["oauth-request", handle], queryFn: () => api.get<Request>(`/api/oauth/consent?request=${encodeURIComponent(handle)}`), enabled: !!me.data && !!handle });
  const [busy, setBusy] = useState<boolean | null>(null); const [err, setErr] = useState<ApiError | null>(null);

  const decide = async (approve: boolean) => {
    setBusy(approve); setErr(null);
    try {
      const r = await api.post<{ redirect_to: string }>("/api/oauth/consent", { request: handle, approve });
      window.location.assign(r.redirect_to); // validated at registration: https, or http on localhost
    } catch (e) { setErr(e as ApiError); setBusy(null); }
  };

  if (me.isLoading || (me.data && req.isLoading && !!handle)) return <Skeleton className="h-64" />;
  if (!me.data) {
    const next = encodeURIComponent(`/oauth/consent?request=${handle}`);
    return <Empty icon={<Plug />} title="Log in to connect your assistant" action={<Link href={`/login?next=${next}`}><Button>Log in</Button></Link>} />;
  }
  if (!req.data) return <Empty icon={<Plug />} title="This sign-in request has expired">Start the connection again from your assistant.</Empty>;

  const r = req.data;
  // Anyone can register an app under any name, so the address it returns to is what identifies it.
  const familiar = /^(claude\.ai|chatgpt\.com|localhost(:\d+)?|127\.0\.0\.1(:\d+)?|\[::1\](:\d+)?)$/.test(r.redirect_host);
  return (
    <div className="mx-auto max-w-xl space-y-5 rounded-card border border-line bg-paper p-6 shadow-card">
      <h1 className="text-2xl font-extrabold">Connect an app to your account?</h1>
      <p>An app calling itself <strong>“{r.client_name}”</strong> wants access as {r.account.name} ({r.account.email}). After you decide you will be sent to <strong className="break-all">{r.redirect_host}</strong>.</p>
      <div className="text-sm">
        <p className="font-semibold">It will be able to:</p>
        <ul className="mt-1 list-disc pl-5 text-muted">
          <li>see your diet, allergies, budget, delivery address and past orders</li>
          <li>change your cart, and place or cancel orders (all simulated)</li>
        </ul>
        <p className="mt-2 text-muted">Your allergy and diet rules still apply. It cannot change them or see your password.</p>
      </div>
      <Notice tone="warn">Only continue if you just started this from your own assistant.
        {!familiar && <> We do not recognise <strong className="break-all">{r.redirect_host}</strong>: the name above could be anything, so check this address.</>}</Notice>
      {err && <Notice tone="error">{err.message}</Notice>}
      <div className="flex flex-wrap gap-3">
        <Button onClick={() => decide(true)} loading={busy === true} disabled={busy !== null}>Allow</Button>
        <Button variant="ghost" onClick={() => decide(false)} loading={busy === false} disabled={busy !== null}>Cancel</Button>
      </div>
    </div>
  );
}
