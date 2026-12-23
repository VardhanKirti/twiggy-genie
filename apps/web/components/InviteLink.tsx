"use client";
import { Check, Copy, MessageCircle, RefreshCw, Share2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Button } from "./ui";

/** Seconds left until `iso`, ticking; 0 once it has passed. */
function useSecondsLeft(iso: string | null) {
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!iso) return setLeft(null);
    const tick = () => setLeft(Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 1000)));
    tick(); const t = setInterval(tick, 1000); return () => clearInterval(t);
  }, [iso]);
  return left;
}

/** The host's share controls: copy, WhatsApp, the phone's share sheet, a live countdown and "new link". */
export default function InviteLink({ groupId, expiresAt, onRenewed }: { groupId: string; expiresAt: string | null; onRenewed: () => void }) {
  const [url, setUrl] = useState<string | null>(null); const [copied, setCopied] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [canShare, setCanShare] = useState(false);
  const left = useSecondsLeft(expiresAt);
  const key = `tg.invite.${groupId}`;
  useEffect(() => { const t = sessionStorage.getItem(key); setUrl(t ? `${window.location.origin}/g/${t}` : null); setCanShare(typeof navigator.share === "function"); }, [key]);
  const renew = async () => {
    setBusy(true); setErr(null);
    try { const r = await api.post<{ join_token: string }>(`/api/groups/${groupId}/rotate-link`); sessionStorage.setItem(key, r.join_token); setUrl(`${window.location.origin}/g/${r.join_token}`); onRenewed(); }
    catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };
  const expired = left === 0;
  const message = `Add your dishes to our Twiggy order (link valid 15 minutes): ${url}`;
  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold" role="timer" aria-label="Time left on link">
        {left === null ? "Invite link" : expired ? <span className="text-chili">Link expired: friends can&apos;t add any more</span> : <>Link open for <span className="tabular-nums text-leaf">{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</span></>}
      </p>
      {url && !expired && (
        <>
          <input readOnly aria-label="Invite link" value={url} onFocus={(e) => e.currentTarget.select()} className="min-h-11 w-full rounded-xl border border-line bg-cream px-3 text-sm" />
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={async () => { await navigator.clipboard?.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1800); }}>{copied ? <><Check className="size-4" aria-hidden />Copied</> : <><Copy className="size-4" aria-hidden />Copy link</>}</Button>
            <a href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-line bg-paper px-4 text-sm font-semibold"><MessageCircle className="size-4" aria-hidden />WhatsApp</a>
            {canShare && <Button variant="secondary" onClick={() => void navigator.share({ text: message }).catch(() => undefined)}><Share2 className="size-4" aria-hidden />Share</Button>}
          </div>
        </>
      )}
      {!url && !expired && <p className="text-sm text-muted">The link is shown only on the device that made it. Make a new one to share again.</p>}
      <button type="button" onClick={renew} disabled={busy} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-leaf underline-offset-2 hover:underline disabled:opacity-50"><RefreshCw className="size-3.5" aria-hidden />New 15-minute link</button>
      {err && <p className="text-sm text-chili">{err}</p>}
    </div>
  );
}
