import type { GenieState } from "./state.js";
import { normalizeAllergens } from "@twiggy/core";

/** Read explicit limits independently of the router. Durations, quantities and per-dish prices are separate. */
export function statedLimits(text: string) {
  const words = text.toLowerCase().replace(/(\d),(?=\d)/g, "$1");
  const caps: number[] = [];
  const amount = /\b(?:budget|under|below|within|less than|at most|maximum|max|up to|upto|not more than|limit|total)\s*(?:(?:is|of|at|to|ka|hai)\s*)?[:=]?\s*(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)(?!\d|\.\d|\s*(?:min(?:ute)?s?|hours?|km|people|plates?)\b)/gi;
  const currency = /(?:₹|\brs\.?|\binr)\s*(\d+(?:\.\d{1,2})?)(?!\d|\.\d)/gi;
  const hinglish = /\b(\d+)(?:\s*(?:rupees?|rupaye?|rs\.?))?\s*(?:ke (?:andar|neeche)|se (?:kam|zyada nahi)|tak\b|के अंदर|से कम|तक)/gu;
  for (const pattern of [amount, currency, hinglish]) {
    for (const m of words.matchAll(pattern)) caps.push(Number(m[1]));
  }
  const perDish = /\b(?:per (?:dish|item|plate|person)|each|a piece)\b/.test(words);
  const price = caps.length ? Math.min(...caps) : undefined;
  const allergies = new Set<string>();
  const exclusions = /\b(no|without|avoid|exclude|allergic to|allergy to|bina)\s+([\p{L}\p{M}_-]+(?:\s+(?!(?:and|no|without|avoid|exclude|bina|allergic|allergy)\b)[\p{L}\p{M}_-]+){0,3})/gu;
  const joined = words.replace(/\b(no|without|avoid|exclude|allergic to|allergy to|bina)\s+([^.!?;]+)/gu, (_, prefix: string, list: string) =>
    prefix + " " + list.replace(/(?:,|\band\b|&)\s*(?=(?:tree nuts?|peanuts?|nuts?|dairy|milk|gluten|wheat|soy|soya|eggs?|shellfish|prawns?|shrimp|sesame|mustard|fish|cashews?|almonds?|groundnuts?)\b)/gu, ` ${prefix} `));
  for (const m of joined.matchAll(exclusions)) {
    const phrase = m[2]!.split(/\s+(?:in|on|for|please|and|but|with|under|below|within|no|without|avoid|exclude)\b/)[0]!;
    const normalized = normalizeAllergens([phrase]);
    if (normalized.canonical.length) {
      normalized.canonical.forEach(a => allergies.add(a));
      continue;
    }
    const first = phrase.replace(/^(?:any|severe) /, "").split(" ")[0]!;
    const known = normalizeAllergens([first]).canonical;
    if (known.length) known.forEach(a => allergies.add(a));
    else if (/^(?:sesame|mustard|fish|til)$/.test(first) || m[1]!.startsWith("allerg")) allergies.add(first);
  }
  const diet: "jain" | "veg" | undefined = /\bjain\b/.test(words) ? "jain" : /\b(?:veg|vegetarian|shakahari)\b/.test(words.replace(/\bnon[ -]?veg(?:etarian)?\b/g, "")) ? "veg" : undefined;
  return { price, perDish, allergies: [...allergies], diet };
}

/** A narrow, fully parsed request delegates the dish choice to Genie. Anything left over goes to the router. */
export function delegatedMeal(text: string) {
  const words = text.toLowerCase().replace(/(\d),(?=\d)/g, "$1").replace(/[.,!?]/g, " ").replace(/\s+/g, " ").trim();
  if (/\d\.\d/.test(text)) return null;
  if (!/\b(?:order|get me|mangao|mangwao|order kar do)\b/.test(words) || !/\b(?:something|anything|kuch)\b/.test(words)) return null;
  const { price, allergies, perDish, diet } = statedLimits(words);
  const time = words.match(/\b(\d{1,3})\s*(?:min(?:ute)?s?)\b/);
  const spicy = /\b(?:spicy|teekha|tikha)\b/.test(words);
  const numbers = words.match(/\d+/g) ?? [];
  if (numbers.length !== (time ? 2 : 1) || perDish || !price || !Number.isSafeInteger(price) || (!time && !spicy && !diet && !allergies.length)) return null;
  const remaining = words
    .replace(/\b(?:no|without|bina)\s+(?:peanuts?|nuts?|groundnuts?|moongphali|dairy|gluten|eggs?|soy|shellfish)\b/g, " ")
    .replace(/(?:₹|\brs\.?|\binr)?\s*\d+\s*(?:min(?:ute)?s?|rupees?|ke andar|se kam)?/g, " ")
    .replace(/\b(?:order|get me|mangao|mangwao|kar do|something|anything|kuch|spicy|teekha|tikha|under|below|within|in|that|arrives|arrive|delivered|delivery|and|please|i am|im|i'm|a|veg|vegetarian|shakahari|jain|mujhe|budget|is|hai|mein|for me|less than|up to|at most)\b/g, " ")
    .trim();
  if (remaining || (time && Number(time[1]) === 0)) return null;
  return {
    maxTotalInr: price, extraAllergens: allergies,
    ...(time ? { maxEtaMinutes: Number(time[1]) } : {}),
    ...(diet ? { diet } : {}),
    ...(spicy ? { minSpice: 3 } : {}),
  };
}

// Devanagari (\u0900-\u097f) is kept so a spoken Hindi "हाँ" survives; the danda (।॥) is punctuation.
const norm = (t: string) => t.toLowerCase().replace(/[’']/g, "").replace(/[\u0964\u0965]/g, " ").replace(/[^a-z0-9₹\p{Script=Devanagari} ]+/gu, " ").replace(/\s+/g, " ").trim();

const APPROVE = new Set([
  "yes", "y", "yep", "yeah", "yup", "ok", "okay", "sure", "confirm", "confirmed", "approve", "approved", "proceed",
  "go ahead", "do it", "place it", "place order", "place the order", "place my order", "yes please", "please do",
  "yes place it", "yes place the order", "yes place my order", "yes confirm", "yes go ahead", "yes do it", "confirm order",
  "confirm the order", "yes confirm order", "yes i confirm", "i confirm", "i approve", "yes proceed", "yes approved",
  // Hinglish and Hindi. Still whole-message only: "haan lekin do kar do" is a change request.
  "haan", "haan ji", "haanji", "ji haan", "haa", "theek hai", "thik hai", "kar do", "haan kar do", "order kar do", "haan order kar do",
  "confirm karo", "confirm kar do", "haan confirm karo", "place kar do", "order place kar do",
  "हाँ", "हां", "हाँ जी", "जी हाँ", "जी हां", "ठीक है", "कर दो", "हाँ कर दो", "ऑर्डर कर दो", "हाँ ऑर्डर कर दो",
]);
const DECLINE = new Set([
  "no", "nope", "nah", "cancel", "dont", "do not", "stop", "not now", "no thanks", "no thank you", "never mind", "nevermind",
  "wait", "hold on", "dont place it", "do not place it", "dont order",
  "nahi", "nahin", "nahi ji", "ji nahi", "nahi chahiye", "mat karo", "order mat karo", "rehne do", "ruko", "cancel karo", "cancel kar do",
  "नहीं", "नही", "जी नहीं", "नहीं चाहिए", "मत करो", "रहने दो", "रुको",
]);

/**
 * Approval is ONLY ever a whole-message affirmative. "yes but make it two" is NOT approval.
 * Callers must additionally require a live pending preview — see {@link approvalFor}.
 */
// Check the original message before norm can discard questions, hesitation or emoji.
export const isPureApproval = (text: string): boolean =>
  /^[a-z\p{Script=Devanagari}\s]+(?:[!।॥]|👍[🏻-🏿]?|✅|\s)*\.?\s*$/iu.test(text) && APPROVE.has(norm(text));

export const isAmbiguousApproval = (text: string): boolean => !isPureApproval(text) && APPROVE.has(norm(text));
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
  /^(please )?((add|get|order|take) )?(me )?(the )?(first|second|third|fourth|fifth|last|1st|2nd|3rd) (one|option|dish)( please)?$/,
  /^(add|get|order) (it|that|this|them|those)$/,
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
  if (cartItemCount > 0 || state.focusDishIds.length > 0 || state.pending || state.choices || state.offer || state.swap) return false;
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
  for (const m of text.matchAll(/(?:₹|rs\.?\s?|inr\s?)\s*([\d,]+(?:\.\d+)?)|([\d,]+(?:\.\d+)?)\s*(?:rupees\b|rupaye\b|rupay\b|रुपये|रुपए)/gi)) {
    const n = round2(Number((m[1] ?? m[2])!.replace(/,/g, "")));
    if (Number.isFinite(n) && !f.amounts.has(n)) issues.push({ kind: "amount", value: String(n) });
  }
  for (const m of text.matchAll(/\b(\d{1,3})\s*(?:-\s*\d{1,3}\s*)?(?:min\b|mins\b|minutes\b|मिनट)/gi)) {
    if (!f.minutes.has(Number(m[1]))) issues.push({ kind: "minutes", value: m[1]! });
  }
  for (const m of text.matchAll(/\bD\d{4}\b/g)) if (!f.dishIds.has(m[0])) issues.push({ kind: "dish_id", value: m[0] });
  for (const m of text.matchAll(/\bR\d{3}\b/g)) if (!f.restaurantIds.has(m[0])) issues.push({ kind: "restaurant_id", value: m[0] });
  return issues;
}

export interface Executed { ok: Set<string> } // tool names that SUCCEEDED this turn

export interface ClaimIssue { claim: "order_placed" | "added_to_cart" | "cancelled" | "removed_from_cart"; }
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
  // The same false claims in Hinglish/Hindi, which the English patterns above would wave through.
  const add = (claim: ClaimIssue["claim"]) => { if (!out.some((x) => x.claim === claim)) out.push({ claim }); };
  if (/order (place |confirm )?(ho ?gaya|ho chuka|kar diya|laga diya)|order (kar|place kar) diya|ऑर्डर (प्लेस |कन्फर्म )?(हो गया|कर दिया)/.test(t) && !ex.ok.has("place_order")) add("order_placed");
  if (/(add|daal) (kar diya|ho gaya)|cart (mein|me) .{0,40}(daal|add kar) ?diya|कार्ट में .{0,40}(डाल|जोड़|ऐड)/.test(t) && !["add_to_cart", "update_cart_item", "replace_cart_item"].some((n) => ex.ok.has(n))) add("added_to_cart");
  if (/cancel (kar diya|ho gaya)|(कैंसिल|रद्द) (कर दिया|हो गया)/.test(t) && !ex.ok.has("cancel_order")) add("cancelled");
  if (/(i(’|')?ve removed|i have removed|removed .{0,60} from your cart|cart (se .{0,30})?(hata|nikal) ?diya|कार्ट से .{0,40}(हटा|निकाल) ?(दिया|दी))/.test(t) && !["remove_from_cart", "replace_cart_item", "clear_cart"].some((n) => ex.ok.has(n))) add("removed_from_cart");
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
