"use client";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, Mic, MicOff, Send, Sparkles, Square, Volume2, VolumeX } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { CandidatesCard, CartCard, ConstraintChips, OfferCard, OrderCard, PreviewCard, Suggestions, ToolTimeline } from "@/components/genie/Cards";
import { Button, Empty, Notice, Skeleton } from "@/components/ui";
import { api } from "@/lib/api";
import { applyEvent, newAssistant, streamChat, type AssistantMsg, type ChatMsg } from "@/lib/genie";
import { qk, useMe } from "@/lib/hooks";
import { forgetChat, loadChat, saveChat } from "@/lib/chat-store";
import { cn } from "@/lib/format";
import { speak, spokenReply, stopSpeaking, useSpeechInput, type VoiceLang } from "@/lib/voice";

const FRIENDLY: Record<string, string> = {
  LLM_UNAVAILABLE: "Genie's language model is unavailable right now. Check your cart and order history before retrying. You can still browse and order from the menus.",
  RATE_LIMITED: "You're sending messages a little fast. Wait a moment and try again.",
};
let seq = 0; const uid = () => `m${Date.now().toString(36)}${seq++}`;

export default function GeniePage() {
  const me = useMe(); const qc = useQueryClient();
  const [msgs, setMsgs] = useState<ChatMsg[]>([]); const [conv, setConv] = useState<string | undefined>(); const [busy, setBusy] = useState(false); const [text, setText] = useState(""); const [loading, setLoading] = useState(true);
  const abort = useRef<AbortController | null>(null); const endRef = useRef<HTMLDivElement>(null);

  // ---- voice: push-to-talk in, spoken replies out ----
  const [lang, setLang] = useState<VoiceLang>("hinglish"); const [aloud, setAloud] = useState(false);
  const toSpeak = useRef<string | null>(null); // the reply id to read once it has finished
  const sendRef = useRef<(i: { message: string; review_turn_id?: string }) => void>(() => undefined);
  const voiceTurn = useRef(false);
  const voiceReview = useRef<string | undefined>(undefined);
  const voice = useSpeechInput((heard) => {
    const review = voiceReview.current;
    voiceReview.current = undefined;
    voiceTurn.current = true;
    sendRef.current({ message: heard, ...(review ? { review_turn_id: review } : {}) });
  }, (draft) => {
    voiceReview.current = undefined;
    setText(draft);
  });
  useEffect(() => {
    const m = msgs.find((x): x is AssistantMsg => x.role === "assistant" && x.id === toSpeak.current);
    if (m?.done) { toSpeak.current = null; speak(spokenReply(m)); }
  }, [msgs]);
  useEffect(() => () => stopSpeaking(), []);
  const talk = () => {
    if (voice.listening) return voice.stop();
    stopSpeaking();
    const last = msgs.at(-1);
    voiceReview.current = last?.role === "assistant" && (last.preview || last.confirmAgain !== undefined) ? last.turnId : undefined;
    voice.start(lang);
  };

  // Bring the chat back, cards included, for an hour after its last message. The server says whose it is and whether it is still there.
  useEffect(() => {
    if (!me.data) return; const saved = loadChat();
    if (!saved) { setLoading(false); return; }
    api.get<{ messages: { role: "user" | "assistant"; text: string }[] }>(`/api/genie/conversations/${saved.conv}`)
      .then((r) => { if (!r.messages.length) return forgetChat(); setConv(saved.conv); setMsgs(saved.msgs); })
      .catch(() => forgetChat()).finally(() => setLoading(false));
  }, [me.data]);
  useEffect(() => { if (conv && msgs.length && !busy) saveChat(conv, msgs); }, [conv, msgs, busy]);
  // Follow the newest message, but stop as soon as the reader scrolls up to look at something earlier.
  const following = useRef(true); const [away, setAway] = useState(false);
  const toLatest = useCallback(() => {
    following.current = true; setAway(false);
    endRef.current?.scrollIntoView({ block: "end", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, []);
  useEffect(() => {
    let y = window.scrollY;
    const onScroll = () => {
      const end = endRef.current?.getBoundingClientRect().bottom; const near = end === undefined || end <= window.innerHeight + 80;
      if (near) following.current = true; else if (window.scrollY < y - 4) following.current = false;
      y = window.scrollY; setAway(!near && !following.current);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => { if (following.current) toLatest(); }, [msgs, toLatest]);
  useEffect(() => () => abort.current?.abort(), []);

  const send = useCallback(async (input: { message?: string; action?: "approve" | "decline"; review_turn_id?: string }) => {
    if (busy) return;
    const userText = input.message ?? (input.action === "approve" ? "Approve this order" : "Not yet");
    const aid = uid(); setBusy(true);
    stopSpeaking(); following.current = true;
    toSpeak.current = aloud || voiceTurn.current ? aid : null; voiceTurn.current = false; // spoken question ⇒ spoken answer
    setMsgs((m) => [...m, { id: uid(), role: "user", text: userText }, newAssistant(aid)]);
    const ctl = new AbortController(); abort.current = ctl;
    let cid = conv;
    for await (const e of streamChat({ conversation_id: cid, ...input }, ctl.signal)) {
      if (e.type === "start") { cid = e.conversation_id; setConv(cid); continue; }
      setMsgs((all) => all.map((m) => (m.id === aid && m.role === "assistant" ? applyEvent(m, e) : m)));
      if (e.type === "cart" || e.type === "preview" || e.type === "order") { void qc.invalidateQueries({ queryKey: qk.cart }); void qc.invalidateQueries({ queryKey: qk.activeGroup }); }
      if (e.type === "order") void qc.invalidateQueries({ queryKey: qk.orders });
    }
    setMsgs((all) => all.map((m) => (m.id === aid && m.role === "assistant" && !m.done ? { ...m, done: true } : m)));
    void qc.invalidateQueries({ queryKey: qk.cart }); void qc.invalidateQueries({ queryKey: qk.activeGroup });
    setBusy(false); abort.current = null;
  }, [busy, conv, qc, aloud]);
  sendRef.current = (i) => void send(i);

  const submit = () => {
    const t = text.trim();
    if (!t || busy) return;
    const last = msgs.at(-1);
    const review = last?.role === "assistant" && (last.preview || last.confirmAgain !== undefined) ? last.turnId : undefined;
    setText("");
    void send({ message: t, ...(review ? { review_turn_id: review } : {}) });
  };
  const stop = () => { abort.current?.abort(); };
  const reset = () => { voice.abort(); stopSpeaking(); toSpeak.current = null; abort.current?.abort(); forgetChat(); setConv(undefined); setMsgs([]); setBusy(false); };

  if (me.isLoading) return <Skeleton className="h-96" />;
  if (!me.data) return <Empty icon={<Sparkles />} title="Meet Genie" action={<Link href="/login?next=/genie"><Button>Log in to chat</Button></Link>}>Genie finds food that fits your diet, allergens and budget, then waits for your approval before ordering.</Empty>;

  const lastPreviewId = [...msgs].reverse().find((m): m is AssistantMsg => m.role === "assistant" && !!m.preview && !m.order)?.id;
  const lastId = msgs.at(-1)?.id;

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-9rem)] max-w-3xl flex-col">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-3xl font-extrabold"><Sparkles className="size-7 text-saffron" aria-hidden />Genie</h1>
          <p className="mt-1 text-sm text-muted">Ask in your own words. Genie only suggests dishes that pass your safety profile ({me.data.profile.diet === "nonveg" ? "non-veg" : me.data.profile.diet}{me.data.profile.allergens.length ? `, no ${me.data.profile.allergens.join(", ").replaceAll("_", " ")}` : ""}) and never orders without your approval. Delivery and payment are simulated. Your chat stays here for an hour.</p>
        </div>
        {msgs.length > 0 && <Button variant="ghost" onClick={reset} className="shrink-0 whitespace-nowrap">New chat</Button>}
      </header>

      <div role="log" aria-live="polite" aria-relevant="additions text" aria-label="Conversation with Genie" className="mt-5 flex-1 space-y-5 pb-4">
        {loading ? <Skeleton className="h-40" /> : msgs.length === 0 ? (
          <div className="space-y-3 rounded-card border border-line bg-paper p-5">
            <p className="font-semibold">Try asking:</p>
            <Suggestions onPick={(t) => void send({ message: t })} disabled={busy} />
          </div>
        ) : msgs.map((m) => m.role === "user" ? (
          <div key={m.id} className="rise flex justify-end"><p className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-leaf px-4 py-2.5 text-white">{m.text}</p></div>
        ) : (
          <article key={m.id} className="rise max-w-full space-y-3" aria-label="Genie's reply">
            <ConstraintChips c={m.constraints} />
            {m.degraded && <p className="text-xs text-muted">The request classifier was unavailable, so Genie used a simpler reading of your message.</p>}
            {m.text ? <p className="whitespace-pre-wrap break-words rounded-2xl rounded-bl-md border border-line bg-paper px-4 py-2.5">{m.text}</p>
              : !m.done && <p className="inline-flex items-center gap-2 rounded-2xl border border-line bg-paper px-4 py-2.5 text-muted" role="status"><span className="inline-flex gap-1" aria-hidden><i className="size-1.5 animate-bounce rounded-full bg-muted" /><i className="size-1.5 animate-bounce rounded-full bg-muted [animation-delay:120ms]" /><i className="size-1.5 animate-bounce rounded-full bg-muted [animation-delay:240ms]" /></span>Genie is working…</p>}
            {m.error && <Notice tone="error" title={m.error.code === "LLM_UNAVAILABLE" ? "Genie is unavailable" : "That didn't go through"}>{FRIENDLY[m.error.code] ?? m.error.message}</Notice>}
            {m.offer && <OfferCard offer={m.offer} active={m.id === lastId && !busy} busy={busy} onAnswer={(yes) => void send({ message: yes ? "yes" : "no" })} />}
            {m.candidates && !m.offer && <CandidatesCard results={m.candidates} />}
            {m.preview && !m.order && <PreviewCard m={m} active={m.id === lastPreviewId && m.id === lastId} busy={busy} onAction={(a) => void send(a === "refresh" || !m.turnId ? { message: "Show my order summary again" } : { action: a, review_turn_id: m.turnId })} />}
            {m.cart && !m.preview && <CartCard cart={m.cart} historical={m.id !== lastId} />}
            {m.confirmAgain !== undefined && m.id === lastId && m.turnId && !busy && (
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void send({ action: "approve", review_turn_id: m.turnId! })}>Confirm ₹{m.confirmAgain} and place order</Button>
                <Button variant="secondary" onClick={() => void send({ action: "decline", review_turn_id: m.turnId! })}>Not yet</Button>
              </div>
            )}
            {m.order && <OrderCard order={m.order} />}
            <ToolTimeline tools={m.tools} defaultOpen={!m.done} />
          </article>
        ))}
        <div ref={endRef} className="h-px scroll-mb-32" aria-hidden />
      </div>

      {voice.listening && <p role="status" className="mb-2 flex items-center gap-2 rounded-2xl border border-leaf/50 bg-sage/60 px-4 py-2.5 text-sm font-medium"><span className="size-2.5 animate-pulse rounded-full bg-chili motion-reduce:animate-none" aria-hidden />{voice.heard || (lang === "hi-IN" ? "सुन रहा हूँ… बोलिए" : "Listening… speak now")}</p>}
      {voice.error && <Notice tone="warn" className="mb-2">{voice.error}</Notice>}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
        {voice.supported ? (
          <label className="inline-flex items-center gap-2 text-muted">Speak in
            <select value={lang} onChange={(e) => setLang(e.target.value as VoiceLang)} className="h-12 min-w-40 rounded-xl border border-line bg-paper px-2 font-medium text-ink">
              <option value="hinglish">Hinglish</option><option value="en-IN">English</option><option value="hi-IN">हिंदी</option>
            </select></label>
        ) : <p className="text-muted">Voice input isn&apos;t available in this browser (try Chrome, Edge or Safari). Typing in Hinglish works everywhere.</p>}
        <button type="button" aria-pressed={aloud} onClick={() => { if (aloud) stopSpeaking(); setAloud(!aloud); }} className={cn("inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line px-3 font-medium", aloud ? "bg-sage text-leaf-dark" : "bg-paper text-muted")}>
          {aloud ? <Volume2 className="size-4" aria-hidden /> : <VolumeX className="size-4" aria-hidden />}Read replies aloud</button>
      </div>

      <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="sticky bottom-[calc(var(--tabbar)+5rem)] z-10 flex items-end gap-2 rounded-2xl border border-line bg-paper p-2 shadow-card lg:bottom-4">
        {away && msgs.length > 0 && <button type="button" onClick={toLatest} className="pop absolute -top-14 left-1/2 inline-flex min-h-11 -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full border border-line bg-paper px-4 text-sm font-semibold shadow-card"><ArrowDown className="size-4" aria-hidden />Jump to latest</button>}
        <label htmlFor="genie-input" className="sr-only">Message Genie</label>
        <textarea id="genie-input" rows={1} value={text} maxLength={1500} onChange={(e) => setText(e.target.value)} placeholder="e.g. veg under ₹250"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
          className="max-h-32 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-3 py-2.5 text-base outline-none" />
        {voice.supported && <Button type="button" variant="secondary" onClick={talk} disabled={busy} aria-pressed={voice.listening} aria-label={voice.listening ? "Stop listening" : "Speak your order"}>{voice.listening ? <MicOff className="size-5" aria-hidden /> : <Mic className="size-5" aria-hidden />}</Button>}
        {busy ? <Button type="button" variant="secondary" onClick={stop} aria-label="Stop listening to this answer"><Square className="size-4" aria-hidden />Stop</Button>
          : <Button type="submit" disabled={!text.trim()} aria-label="Send message"><Send className="size-4" aria-hidden /><span className="hidden sm:inline">Send</span></Button>}
      </form>
      {voice.supported && !busy && <p className="mt-1 text-center text-xs text-muted">{voice.listening && lang === "hinglish" ? "Keep speaking across languages. Tap the mic again to finish." : "Your browser transcribes speech. Review the summary, then tap Approve or use the mic to say yes."}</p>}
      {busy && <p className="mt-1 text-center text-xs text-muted">Stopping only stops the display. Genie finishes the step it is on, so check the cart before asking again.</p>}
    </div>
  );
}
