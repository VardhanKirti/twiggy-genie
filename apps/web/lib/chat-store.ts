import type { ChatMsg } from "./genie";

/** The visible chat, kept in this browser for one hour after its last message so an order can be decided later. */
const KEY = "tg.genie.chat";
const HOUR = 3_600_000;

export function loadChat(): { conv: string; msgs: ChatMsg[] } | null {
  try {
    const c = JSON.parse(localStorage.getItem(KEY) ?? "null") as { conv: string; msgs: ChatMsg[]; at: number } | null;
    if (c && Date.now() - c.at < HOUR) return c;
    forgetChat();
  } catch { /* storage blocked or damaged: start fresh */ }
  return null;
}
export function saveChat(conv: string, msgs: ChatMsg[]) {
  try {
    const old = JSON.parse(localStorage.getItem(KEY) ?? "null") as { conv: string; msgs: ChatMsg[]; at: number } | null;
    // Re-opening the page is not activity, so it must not restart the hour.
    const at = old?.conv === conv && old.msgs.length === msgs.length ? old.at : Date.now();
    localStorage.setItem(KEY, JSON.stringify({ conv, msgs, at }));
  } catch { /* storage full or blocked: the chat just won't survive a reload */ }
}
export function forgetChat() { try { localStorage.removeItem(KEY); } catch { /* nothing to forget */ } }
