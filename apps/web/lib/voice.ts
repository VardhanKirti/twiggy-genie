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

export type VoiceLang = "en-IN" | "hi-IN" | "hinglish";
const ERRORS: Record<string, string> = {
  "not-allowed": "Microphone access is blocked. Allow it in your browser's site settings, or just type.",
  "service-not-allowed": "This browser doesn't allow speech recognition. You can type instead.",
  "no-speech": "I didn't hear anything. Tap the mic and try again.",
  "audio-capture": "No microphone was found.",
  network: "Speech recognition needs an internet connection.",
};

/** Keep a mixed-language turn open through pauses. An unfinished fragment can only become an editable draft. */
export function useSpeechInput(onFinal: (text: string) => void, onDraft: (text: string) => void) {
  const [supported, setSupported] = useState(false); const [listening, setListening] = useState(false); const [heard, setHeard] = useState(""); const [error, setError] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null); const done = useRef(onFinal); done.current = onFinal;
  const draft = useRef(onDraft); draft.current = onDraft;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const abort = useCallback(() => {
    clearTimeout(timer.current);
    const active = rec.current;
    rec.current = null;
    active?.abort();
    setListening(false);
    setHeard("");
  }, []);
  useEffect(() => { setSupported(!!ctor()); return abort; }, [abort]);
  const start = useCallback((lang: VoiceLang) => {
    const C = ctor(); if (!C) return;
    abort();
    const r = new C(); rec.current = r;
    r.lang = lang === "hinglish" ? "hi-IN" : lang;
    r.interimResults = true;
    r.continuous = lang === "hinglish";
    let transcript = "";
    let complete = false;
    let failed = false;
    r.onresult = (e) => {
      if (rec.current !== r || failed) return;
      const all = Array.from(e.results);
      transcript = all.map(x => x[0]?.transcript.trim()).filter(Boolean).join(" ");
      complete = all.every(x => x.isFinal);
      setHeard(transcript);
      clearTimeout(timer.current);
      if (r.continuous && complete && transcript)
        timer.current = setTimeout(() => { if (rec.current === r) r.stop(); }, 1800);
    };
    r.onerror = (e) => {
      if (rec.current !== r) return;
      failed = true;
      clearTimeout(timer.current);
      if (e.error !== "aborted") setError(ERRORS[e.error] ?? "Couldn't hear that. You can type instead.");
    };
    r.onend = () => {
      if (rec.current !== r) return;
      clearTimeout(timer.current);
      rec.current = null;
      setListening(false);
      setHeard("");
      if (!transcript) return;
      if (failed || !complete) draft.current(transcript);
      else done.current(transcript);
    };
    setError(null); setHeard(""); setListening(true);
    try { r.start(); } catch { abort(); setError("Couldn't start the microphone. Try again."); }
  }, [abort]);
  const stop = useCallback(() => { clearTimeout(timer.current); rec.current?.stop(); }, []);
  return { supported, listening, heard, error, start, stop, abort };
}

// Some systems ship only English voices. Roman Hindi gives those voices pronounceable text.
const letters: Record<string, string> = {
  अ:"a", आ:"aa", इ:"i", ई:"ee", उ:"u", ऊ:"oo", ऋ:"ri", ए:"e", ऐ:"ai", ओ:"o", औ:"au",
  क:"k", ख:"kh", ग:"g", घ:"gh", ङ:"ng", च:"ch", छ:"chh", ज:"j", झ:"jh", ञ:"ny",
  ट:"t", ठ:"th", ड:"d", ढ:"dh", ण:"n", त:"t", थ:"th", द:"d", ध:"dh", न:"n",
  प:"p", फ:"ph", ब:"b", भ:"bh", म:"m", य:"y", र:"r", ल:"l", व:"v", श:"sh", ष:"sh", स:"s", ह:"h",
  "ं":"n", "ँ":"n", "ः":"h", "़":"", "।":".", "॥":".",
};
const vowels: Record<string, string> = { "ा":"aa", "ि":"i", "ी":"ee", "ु":"u", "ू":"oo", "ृ":"ri", "े":"e", "ै":"ai", "ो":"o", "ौ":"au", "्":"" };
function romanHindi(text: string) {
  return text.normalize("NFD").replace(/[क-ह]़?/gu, (syllable: string, index: number, source: string) => {
    const nextIndex = index + syllable.length;
    const next = source.charAt(nextIndex);
    const previous = source.charAt(index - 1);
    const medial = (/[अ-औ]/.test(previous) || !!vowels[previous]) && /[क-ह]/.test(next) && !!vowels[source.charAt(nextIndex + 1)];
    const consonant = syllable.charAt(0);
    const implicit = !(next in vowels) && !medial && /[\u0900-\u0963]/.test(next) ? "a" : "";
    return (letters[consonant] ?? consonant) + implicit;
  }).replace(/[\u0900-\u097f]/g, ch => vowels[ch] ?? letters[ch] ?? (/[०-९]/.test(ch) ? String(ch.charCodeAt(0) - 0x966) : ""));
}

let playback = 0;
export function stopSpeaking() {
  playback++;
  if (typeof window !== "undefined") window.speechSynthesis?.cancel();
}
export function speak(text: string) {
  const synth = window.speechSynthesis;
  if (!synth || !text) return;
  stopSpeaking();
  const id = playback;
  const voices = synth.getVoices();
  const pick = (lang: string) => voices.find(v => v.lang.replace("_", "-").toLowerCase() === lang)
    ?? voices.find(v => v.lang.toLowerCase().startsWith(lang.slice(0, 2)));
  const hindi = pick("hi-in");
  const english = pick("en-in");
  const parts = text.replace(/₹\s?([\d,]+(?:\.\d+)?)/g, "$1 rupees").replace(/\bmin\b/g, "minutes")
    .split(/([\u0900-\u097f]+(?:[\s,]+[\u0900-\u097f]+)*)/u).filter(s => /[\p{L}\p{N}]/u.test(s));
  const read = (index: number, fallback = false) => {
    const part = parts[index];
    if (playback !== id || !part) return;
    const isHindi = /[\u0900-\u097f]/.test(part);
    const useHindi = isHindi && !fallback && !!hindi;
    const u = new SpeechSynthesisUtterance(isHindi && !useHindi ? romanHindi(part) : part);
    const voice = useHindi ? hindi : english;
    u.lang = voice?.lang ?? (useHindi ? "hi-IN" : "en-IN");
    if (voice) u.voice = voice;
    u.onend = () => read(index + 1);
    u.onerror = event => {
      if (event.error === "canceled" || event.error === "interrupted") return;
      if (useHindi) read(index, true);
      else read(index + 1);
    };
    synth.speak(u);
  };
  read(0);
}

/** What to read aloud for one reply. An order summary is read back from the server's card data, never from model prose. */
export function spokenReply(m: AssistantMsg): string {
  if (m.error) return "Something went wrong. Please check the screen.";
  if (m.preview && !m.order) {
    const p = m.preview;
    const items = p.items.map((i) => `${i.quantity} ${i.name}`).join(", ");
    if (/[\u0900-\u097f]/.test(m.text))
      return `${p.restaurant.name} से ${items}। कुल ${p.total_inr} रुपये। ऑर्डर की पुष्टि करने के लिए हाँ बोलें या मंज़ूर करें।`;
    return `${items}, from ${p.restaurant.name}. Total ${p.total_inr} rupees. Review the summary, then tap Approve or use the microphone to say yes. You can also tell me what to change.`;
  }
  return m.text;
}
