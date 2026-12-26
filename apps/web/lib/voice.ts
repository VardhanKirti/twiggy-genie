"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AssistantMsg } from "./genie";

/** The parts of the browser's Web Speech API we use (not in TypeScript's DOM library). */
interface Recognition {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
type RecognitionCtor = new () => Recognition;
const ctor = (): RecognitionCtor | undefined => {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

export type VoiceLang = "en-IN" | "hi-IN";
const ERRORS: Record<string, string> = {
  "not-allowed": "Microphone access is blocked. Allow it in your browser's site settings, or just type.",
  "service-not-allowed": "This browser doesn't allow speech recognition. You can type instead.",
  "no-speech": "I didn't hear anything. Tap the mic and try again.",
  "audio-capture": "No microphone was found.",
  network: "Speech recognition needs an internet connection.",
};

/** Push-to-talk: one utterance per tap. Words appear as they are heard; the final text is handed back once. */
export function useSpeechInput(onFinal: (text: string) => void) {
  const [supported, setSupported] = useState(false); const [listening, setListening] = useState(false); const [heard, setHeard] = useState(""); const [error, setError] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null); const done = useRef(onFinal); done.current = onFinal;
  useEffect(() => { setSupported(!!ctor()); return () => rec.current?.abort(); }, []);
  const start = useCallback((lang: VoiceLang) => {
    const C = ctor(); if (!C) return;
    rec.current?.abort();
    const r = new C(); rec.current = r;
    r.lang = lang; r.interimResults = true; r.continuous = false;
    let final = "";
    r.onresult = (e) => {
      const all = Array.from(e.results);
      setHeard(all.map((x) => x[0]!.transcript).join(""));
      final = all.filter((x) => x.isFinal).map((x) => x[0]!.transcript).join("").trim();
    };
    r.onerror = (e) => { final = ""; if (e.error !== "aborted") setError(ERRORS[e.error] ?? "Couldn't hear that. You can type instead."); };
    r.onend = () => { if (rec.current !== r) return; rec.current = null; setListening(false); setHeard(""); if (final) done.current(final); };
    setError(null); setHeard(""); setListening(true);
    try { r.start(); } catch { setListening(false); setError("Couldn't start the microphone. Try again."); }
  }, []);
  const stop = useCallback(() => rec.current?.stop(), []);
  return { supported, listening, heard, error, start, stop };
}

export function stopSpeaking() { if (typeof window !== "undefined") window.speechSynthesis?.cancel(); }
export function speak(text: string) {
  const synth = window.speechSynthesis; if (!synth || !text) return;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text.replace(/₹\s?([\d,]+(?:\.\d+)?)/g, "$1 rupees").replace(/\bmin\b/g, "minutes"));
  u.lang = /[\u0900-\u097f]/.test(text) ? "hi-IN" : "en-IN";
  const voice = synth.getVoices().find((v) => v.lang.replace("_", "-") === u.lang);
  if (voice) u.voice = voice;
  synth.speak(u);
}

/** What to read aloud for one reply. An order summary is read back from the server's card data, never from model prose. */
export function spokenReply(m: AssistantMsg): string {
  if (m.error) return "Something went wrong. Please check the screen.";
  if (m.preview && !m.order) {
    const p = m.preview;
    const items = p.items.map((i) => `${i.quantity} ${i.name}`).join(", ");
    return `${items}, from ${p.restaurant.name}. Total ${p.total_inr} rupees. Review the summary, then tap Approve or use the microphone to say yes. You can also tell me what to change.`;
  }
  return m.text;
}
