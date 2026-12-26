import type { Cart, Order, Preview, SearchResult } from "./api";

/** Mirrors `GenieEvent` in apps/api/src/agent/genie.ts. Cards are backend-populated; the chat text is never trusted for facts. */
/** Mirrors `ConstraintsSchema` in apps/api/src/agent/state.ts (camelCase, request-level constraints only). */
export interface Constraints { diet?: string; extraAllergens?: string[]; maxTotalInr?: number; maxPriceInr?: number; maxEtaMinutes?: number; minSpice?: number; maxSpice?: number; cuisine?: string; query?: string }
export type GenieEvent =
  | { type: "start"; conversation_id: string; turn_id: string }
  | { type: "route"; route: string; constraints: Constraints; degraded?: "router_fallback" }
  | { type: "tool"; name: string; status: "start" | "ok" | "error"; ms?: number; summary?: string; args?: unknown; code?: string }
  | { type: "text"; delta: string }
  | { type: "candidates"; results: SearchResult }
  | { type: "cart"; cart: Cart }
  | { type: "preview"; preview: Omit<Preview, "confirmation_id"> }
  | { type: "confirm_again"; total_inr: number }
  | { type: "offer"; dish_id: string; name: string; restaurant: string; price_inr: number; quantity: number; requested: string | null }
  | { type: "order"; order: Order }
  | { type: "done"; turn_id: string; route: string; latency_ms: number; first_token_ms: number | null; tools: string[]; text: string }
  | { type: "error"; code: string; message: string };

export interface Offer { dish_id: string; name: string; restaurant: string; price_inr: number; quantity: number; requested: string | null }
export interface ToolStep { name: string; status: "running" | "ok" | "error"; ms?: number; summary?: string; code?: string; args?: unknown }
export interface AssistantMsg {
  id: string; role: "assistant"; text: string; turnId?: string; route?: string; degraded?: boolean; constraints?: Constraints; tools: ToolStep[];
  offer?: Offer; candidates?: SearchResult; cart?: Cart; preview?: Omit<Preview, "confirmation_id">; previewAt?: number; order?: Order;
  error?: { code: string; message: string }; done: boolean; latency_ms?: number;
  confirmAgain?: number;
}
export interface UserMsg { id: string; role: "user"; text: string }
export type ChatMsg = UserMsg | AssistantMsg;

export const newAssistant = (id: string): AssistantMsg => ({ id, role: "assistant", text: "", tools: [], done: false });

/** Pure reducer so the same logic is unit-testable and the UI never mutates state in place. */
export function applyEvent(m: AssistantMsg, e: GenieEvent, now = Date.now()): AssistantMsg {
  switch (e.type) {
    case "route": return { ...m, route: e.route, constraints: e.constraints, degraded: !!e.degraded };
    case "tool": {
      if (e.status === "start") return { ...m, tools: [...m.tools, { name: e.name, status: "running", args: e.args }] };
      const i = [...m.tools].map((t) => t.name === e.name && t.status === "running").lastIndexOf(true);
      const step: ToolStep = { name: e.name, status: e.status, ...(e.ms !== undefined ? { ms: e.ms } : {}), ...(e.summary ? { summary: e.summary } : {}), ...(e.code ? { code: e.code } : {}) };
      return { ...m, tools: i < 0 ? [...m.tools, step] : m.tools.map((t, k) => (k === i ? { ...t, ...step } : t)) };
    }
    case "text": return { ...m, text: m.text + e.delta };
    case "candidates": return { ...m, candidates: e.results };
    case "cart": return { ...m, cart: e.cart };
    case "preview": return { ...m, preview: e.preview, previewAt: now };
    case "confirm_again": return { ...m, confirmAgain: e.total_inr };
    case "offer": return { ...m, offer: { dish_id: e.dish_id, name: e.name, restaurant: e.restaurant, price_inr: e.price_inr, quantity: e.quantity, requested: e.requested } };
    case "order": return { ...m, order: e.order };
    case "error": return { ...m, tools: m.tools.map((step) =>
      step.status === "running" ? { ...step, status: "error", code: e.code } : step), error: { code: e.code, message: e.message }, done: true };
    case "done": return { ...m, done: true, turnId: e.turn_id, latency_ms: e.latency_ms };
    default: return m;
  }
}

/** Incremental SSE parser: feed decoded chunks, get complete events. */
export function sseParser() {
  let buf = "";
  return (chunk: string): { event: string; data: string }[] => {
    buf += chunk.replace(/\r\n/g, "\n");
    const out: { event: string; data: string }[] = [];
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      let event = "message"; const data: string[] = [];
      for (const line of block.split("\n")) {
        if (line.startsWith(":")) continue;
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (data.length) out.push({ event, data: data.join("\n") });
    }
    return out;
  };
}

export interface ChatInput { conversation_id?: string | undefined; message?: string | undefined; action?: "approve" | "decline" | undefined; review_turn_id?: string | undefined }

/** POSTs a turn and yields events. Network/HTTP failures surface as a final `error` event (never a thrown, half-rendered state). */
export async function* streamChat(input: ChatInput, signal: AbortSignal): AsyncGenerator<GenieEvent> {
  // A silent connection must release the composer even if the server never closes it.
  const timeout = AbortSignal.timeout(50_000);
  const requestSignal = AbortSignal.any([signal, timeout]);
  let res: Response;
  try {
    res = await fetch("/api/genie/chat", { method: "POST", signal: requestSignal, credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "text/event-stream", "X-Twiggy-CSRF": "1" }, body: JSON.stringify(input) });
  } catch {
    if (signal.aborted) return;
    if (timeout.aborted) {
      yield { type: "error", code: "TIMEOUT", message: "Genie took too long. Check your cart and orders before trying again." };
      return;
    }
    yield { type: "error", code: "NETWORK", message: "Can't reach Genie. Check your connection and try again." }; return;
  }
  if (!res.ok || !res.body) {
    let message = "Genie couldn't take that request."; let code = "HTTP_" + res.status;
    try { const j = await res.json(); if (j?.error) { message = j.error.message; code = j.error.code; } } catch { /* keep default */ }
    yield { type: "error", code, message }; return;
  }
  const parse = sseParser(); const reader = res.body.getReader(); const dec = new TextDecoder();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const ev of parse(dec.decode(value, { stream: true }))) {
        let event: GenieEvent;
        try { event = JSON.parse(ev.data) as GenieEvent; } catch { continue; }
        if (!event?.type) continue;
        yield event;
        if (event.type === "done" || event.type === "error") return;
      }
    }
  } catch {
    if (signal.aborted) return;
    if (timeout.aborted) {
      yield { type: "error", code: "TIMEOUT", message: "Genie took too long. Check your cart and orders before trying again." };
      return;
    }
    yield { type: "error", code: "STREAM_INTERRUPTED", message: "The connection dropped mid-answer. Check your cart and orders before trying again." }; return;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  if (!signal.aborted) yield { type: "error", code: "STREAM_INTERRUPTED", message: "The answer ended early. Check your cart and orders before trying again." };
}
