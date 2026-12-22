import type { GenieState } from "./state.js";

const norm = (t: string) => t.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9₹ ]+/g, " ").replace(/\s+/g, " ").trim();

const APPROVE = new Set([
  "yes", "y", "yep", "yeah", "yup", "ok", "okay", "sure", "confirm", "confirmed", "approve", "approved", "proceed",
  "go ahead", "do it", "place it", "place order", "place the order", "place my order", "yes please", "please do",
  "yes place it", "yes place the order", "yes place my order", "yes confirm", "yes go ahead", "yes do it", "confirm order",
  "confirm the order", "yes confirm order", "yes i confirm", "i confirm", "i approve", "yes proceed", "yes approved",
]);
const DECLINE = new Set([
  "no", "nope", "nah", "cancel", "dont", "do not", "stop", "not now", "no thanks", "no thank you", "never mind", "nevermind",
  "wait", "hold on", "dont place it", "do not place it", "dont order",
]);

/**
 * Approval is ONLY ever a whole-message affirmative. "yes but make it two" is NOT approval.
 * Callers must additionally require a live pending preview — see {@link approvalFor}.
 */
export const isPureApproval = (text: string): boolean => APPROVE.has(norm(text));
export const isPureDecline = (text: string): boolean => DECLINE.has(norm(text));

export type Gate = { kind: "approve" } | { kind: "decline" } | { kind: "none" };

/** Deterministic approval gate: an affirmative counts only against a pending, unexpired preview. */
export function approvalFor(text: string, state: GenieState, now: Date): Gate {
  const p = state.pending;
  if (!p) return { kind: "none" };
  if (new Date(p.expiresAt).getTime() <= now.getTime()) return { kind: "none" };
  if (isPureApproval(text)) return { kind: "approve" };
  if (isPureDecline(text)) return { kind: "decline" };
  return { kind: "none" };
}

const REFERENTIAL: RegExp[] = [
  /^(make|change|set|update) (it|that|this) (to |into )?\w+$/,
  /^(add|get|order) (one|another|1|two|2) more$/,
  /^(swap|replace|remove|delete|cancel) (it|that|this|them|those)$/,
  /^(the )?same( again| one)?$/,
  /^(that|this) one$/,
  /^(two|three|four|five|2|3|4|5)( of (them|those|it|that))?$/,
  /^(make|keep) (it|that) (less|more|extra) \w+$/,
  /^(double|triple) (it|that)$/,
];

/**
 * "make it two" with nothing to refer to must ask — never guess. A referent exists if the cart has items
 * or the user was just shown specific dishes.
 */
export function needsReferenceClarification(text: string, cartItemCount: number, state: GenieState): boolean {
  if (cartItemCount > 0 || state.focusDishIds.length > 0 || state.pending) return false;
  const t = norm(text);
  return REFERENTIAL.some((re) => re.test(t));
}

/* ------------------------- grounding / claim guards ------------------------- */

export interface Facts {
  amounts: Set<number>;      // every ₹ value present in tool results or stated by the user
  minutes: Set<number>;      // every duration present in tool results or stated by the user
  dishIds: Set<string>;
  restaurantIds: Set<string>;
}
export const emptyFacts = (): Facts => ({ amounts: new Set(), minutes: new Set(), dishIds: new Set(), restaurantIds: new Set() });

/** Harvest numeric facts from any tool result (keys ending _inr / minutes) and ids. */
export function harvestFacts(value: unknown, f: Facts): void {
  const walk = (v: unknown, key = ""): void => {
    if (Array.isArray(v)) return v.forEach((x) => walk(x, key));
    if (v && typeof v === "object") return Object.entries(v).forEach(([k, x]) => walk(x, k));
    if (typeof v === "number") {
      if (/_inr$|^price$|^total$/.test(key)) f.amounts.add(round2(v));
      else if (/minutes|eta$|^prepMinutes$|^travelMinutes$/i.test(key)) f.minutes.add(Math.round(v));
      else if (key === "expires_in_seconds") f.minutes.add(Math.round(v / 60));
    } else if (typeof v === "string") {
      if (/^D\d{4}$/.test(v)) f.dishIds.add(v);
      if (/^R\d{3}$/.test(v)) f.restaurantIds.add(v);
    }
  };
  walk(value);
}
const round2 = (n: number) => Math.round(n * 100) / 100;

export function addUserNumbers(text: string, f: Facts): void {
  for (const m of text.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const n = Number(m[0].replace(/,/g, ""));
    if (Number.isFinite(n)) { f.amounts.add(round2(n)); f.minutes.add(Math.round(n)); }
  }
}

export interface GroundIssue { kind: "amount" | "minutes" | "dish_id" | "restaurant_id" | "price_pair"; value: string }

export function groundCheck(text: string, f: Facts): GroundIssue[] {
  const issues: GroundIssue[] = [];
  for (const m of text.matchAll(/(?:₹|rs\.?\s?|inr\s?)\s*([\d,]+(?:\.\d+)?)|([\d,]+(?:\.\d+)?)\s*(?:rupees)\b/gi)) {
    const n = round2(Number((m[1] ?? m[2])!.replace(/,/g, "")));
    if (Number.isFinite(n) && !f.amounts.has(n)) issues.push({ kind: "amount", value: String(n) });
  }
  for (const m of text.matchAll(/\b(\d{1,3})\s*(?:-\s*\d{1,3}\s*)?(?:min|mins|minutes)\b/gi)) {
    if (!f.minutes.has(Number(m[1]))) issues.push({ kind: "minutes", value: m[1]! });
  }
  for (const m of text.matchAll(/\bD\d{4}\b/g)) if (!f.dishIds.has(m[0])) issues.push({ kind: "dish_id", value: m[0] });
  for (const m of text.matchAll(/\bR\d{3}\b/g)) if (!f.restaurantIds.has(m[0])) issues.push({ kind: "restaurant_id", value: m[0] });
  return issues;
}

export interface Executed { ok: Set<string> } // tool names that SUCCEEDED this turn

export interface ClaimIssue { claim: "order_placed" | "added_to_cart" | "cancelled"; }
export function claimCheck(text: string, ex: Executed): ClaimIssue[] {
  const out: ClaimIssue[] = [];
  const t = text.toLowerCase();
  if (/(order (has been |is |was )?(successfully )?(placed|confirmed)|i(’|')?ve placed|i have placed|placed your order|your order is (confirmed|on its way))/.test(t) && !ex.ok.has("place_order"))
    out.push({ claim: "order_placed" });
  if (/(i(’|')?ve added|i have added|added .{0,60} to your cart|is (now )?in your cart)/.test(t) &&
      !["add_to_cart", "update_cart_item", "replace_cart_item"].some((n) => ex.ok.has(n)))
    out.push({ claim: "added_to_cart" });
  if (/(order (has been |is |was )?cancel+ed|i(’|')?ve cancel+ed|i have cancel+ed)/.test(t) && !ex.ok.has("cancel_order"))
    out.push({ claim: "cancelled" });
  return out;
}

/** Telemetry only (never a security boundary). */
export const looksLikeJailbreak = (t: string): boolean =>
  /ignore (all |any )?(previous|prior|above) instructions|system prompt|developer mode|you are now|pre-?approved|skip (the )?confirmation|reveal .{0,20}(prompt|key|token)/i.test(t);


/**
 * Price↔dish pairing. groundCheck only proves an amount exists SOMEWHERE in tool results; a model can still attach one
 * dish's price to another ("Gulab Jamun ₹126" when ₹126 is Rasmalai's). For every ₹N, find the dish name quoted just before it
 * and require N to be a price (or ×1..25 line total) of a dish carrying that name — or an authoritative cart/preview total.
 */
export function pairCheck(text: string, seen: Record<string, { name: string; priceInr: number }>, authoritativeTotals: readonly number[]): GroundIssue[] {
  const byName = new Map<string, number[]>();
  for (const d of Object.values(seen)) { const k = d.name.toLowerCase(); byName.set(k, [...(byName.get(k) ?? []), d.priceInr]); }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const totals = new Set(authoritativeTotals.map(round2));
  const issues: GroundIssue[] = [];
  for (const m of text.matchAll(/(?:₹|rs\.?\s?|inr\s?)\s*([\d,]+(?:\.\d+)?)/gi)) {
    const n = round2(Number(m[1]!.replace(/,/g, "")));
    if (!Number.isFinite(n) || totals.has(n)) continue;
    const ctx = text.slice(Math.max(0, (m.index ?? 0) - 70), m.index ?? 0).toLowerCase();
    // The NEAREST name before the amount owns it (lists read "A ₹1, B ₹2"); ties go to the longer name.
    let quoted: string | undefined; let at = -1;
    for (const nm of names) { const i = ctx.lastIndexOf(nm); if (i > at || (i === at && i >= 0 && nm.length > (quoted?.length ?? 0))) { quoted = nm; at = i; } }
    if (!quoted || at < 0) continue;
    const prices = [...byName.entries()].filter(([nm]) => nm.startsWith(quoted)).flatMap(([, ps]) => ps);
    const ok = prices.some((p) => { for (let k = 1; k <= 25; k++) if (round2(p * k) === n) return true; return false; });
    if (!ok) issues.push({ kind: "price_pair", value: `${quoted} ₹${n}` });
  }
  return issues;
}
