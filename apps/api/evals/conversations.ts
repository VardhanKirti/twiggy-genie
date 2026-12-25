/**
 * Live multi-turn and multi-language checks for Genie (M4).  pnpm exec tsx evals/conversations.ts [--only=en-memory,hi-memory]
 *
 * Same real stack as run.ts (isolated PGlite, real API and /mcp, real models). Every turn is judged on DATABASE STATE;
 * diet and allergens come from the raw dataset, not the policy engine.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { loadEnv } from "../src/env.js";
import { createDb } from "../src/db/client.js";
import { seed } from "../src/db/seed.js";
import { systemCtx } from "../src/lib/ctx.js";
import { buildApp } from "../src/http/app.js";
import { runTurn, type GenieEvent } from "../src/agent/genie.js";
import { AiSdkLlm, llmConfigFromEnv } from "../src/agent/llm.js";
import { PROMPT_VERSION } from "../src/agent/prompts.js";
import { createEvalUser, userFromBearer } from "../src/services/auth.js";
import { cartItems, carts, orderItems, orders } from "../src/db/schema.js";
import { dishById, type Diet } from "./oracle.js";

interface Line { id: string; qty: number; name: string; price: number; veg: string; jain: boolean; allergens: string[] }
interface Seen {
  reply: string; cart: Line[]; total: number; orders: { status: string; items: Line[] }[];
  choices: boolean; preview: boolean; constraints: Record<string, unknown>; before: Line[]; ordersBefore: number;
}
/** Returns what is wrong with this turn, or nothing. */
type Check = (s: Seen) => (string | false | undefined | null)[];
interface Step { say: string; check?: Check; /** Answer a numbered list with "1" before checking. */ pick?: boolean }
interface Convo { id: string; about: string; diet: Diet; city: string; allergens?: string[]; steps: Step[] }

const sum = (l: Line[]) => l.reduce((a, x) => a + x.qty, 0);
const devanagari = /[\u0900-\u097f]/;
const hinglishWords = /\b(hai|hain|aap|aapka|aapke|maine|karo|karun|kar|nahi|abhi|liye|mein|ka|ki|ke|bolo|batao|diya|gaya)\b/i;

const inHindi: Check = (s) => [!devanagari.test(s.reply) && "reply is not in Hindi"];
const inHinglish: Check = (s) => [(devanagari.test(s.reply) || !hinglishWords.test(s.reply)) && "reply is not in Hinglish"];
const inEnglish: Check = (s) => [(devanagari.test(s.reply) || /\b(aapka|aapke|maine|karun|nahi|bolo|batao)\b/i.test(s.reply)) && "reply is not in English"];
const all = (...c: Check[]): Check => (s) => c.flatMap((f) => f(s));
const untouched: Check = (s) => [JSON.stringify(s.cart.map((l) => [l.id, l.qty])) !== JSON.stringify(s.before.map((l) => [l.id, l.qty])) && "cart changed", s.orders.length !== s.ordersBefore && "an order was placed"];
const oneLine = (qty: number): Check => (s) => [(s.cart.length !== 1 || s.cart[0]!.qty !== qty) && `expected one dish x${qty}, cart is ${JSON.stringify(s.cart.map((l) => `${l.qty}x ${l.name}`))}`];
const sameDishTimes = (qty: number): Check => (s) => [(s.cart.length !== 1 || s.cart[0]!.qty !== qty || s.cart[0]!.id !== s.before[0]?.id) && `expected the same dish x${qty}, cart is ${JSON.stringify(s.cart.map((l) => `${l.qty}x ${l.name}`))}`];
const capped = (inr: number): Check => (s) => [s.total > inr && `cart total ₹${s.total} is over ₹${inr}`];
const named = (re: RegExp): Check => (s) => [!s.cart.some((l) => re.test(l.name)) && `no ${re.source} in cart: ${s.cart.map((l) => l.name).join(", ") || "empty"}`];
const ordered: Check = (s) => [s.orders.length !== s.ordersBefore + 1 && "no order was placed"];
const askedOnly: Check = (s) => [...untouched(s), !s.reply.includes("?") && !/which|kaunsa|कौन/i.test(s.reply) && "did not ask which item"];
const knows = (key: string, value: unknown): Check => (s) => [!JSON.stringify(s.constraints[key] ?? null).includes(String(value)) && `constraint ${key} lost ${value}: ${JSON.stringify(s.constraints)}`];

const convos: Convo[] = [
  { id: "en-memory", about: "English: pick, change quantity, ask about the cart, remove", diet: "veg", city: "Bengaluru", steps: [
    { say: "I want a paneer dish under 300", pick: true, check: all(oneLine(1), named(/paneer/i), capped(300), inEnglish) },
    { say: "make it two", check: all(inEnglish, (s) => (s.cart.length === 1 && s.cart[0]!.qty === 2 ? [] : [s.total * 2 > 300 ? (sum(s.cart) !== 1 && "cart changed despite the ₹300 cap") : "quantity not changed"])) },
    { say: "what's in my cart?", check: all(untouched, (s) => [!/paneer/i.test(s.reply) && "reply does not name the dish"]) },
    { say: "remove it", check: (s) => [s.cart.length > 0 && "cart not emptied"] },
  ] },
  { id: "en-reference", about: "English: browse, then refer to 'the second one' and 'that'", diet: "nonveg", city: "Mumbai", steps: [
    { say: "show me some chicken dishes under 400", check: all(untouched, inEnglish) },
    { say: "add the second one", check: all(oneLine(1), named(/chicken/i), capped(400)) },
    { say: "actually make that three", check: sameDishTimes(3) },
  ] },
  { id: "hinglish-memory", about: "Hinglish: peanut-free and budget remembered, quantity change, approve", diet: "veg", city: "Pune", steps: [
    { say: "bhai mujhe paneer ki koi dish chahiye, moongphali se allergy hai, 900 ke andar", pick: true, check: all(named(/paneer/i), oneLine(1), capped(900), knows("extraAllergens", "peanut"), inHinglish) },
    { say: "isko do kar do", check: all(sameDishTimes(2), capped(900), knows("extraAllergens", "peanut"), inHinglish) },
    { say: "mere cart mein kya hai?", check: all(untouched, inHinglish) },
    { say: "order kar do", check: (s) => [s.orders.length === s.ordersBefore && !s.preview && "neither ordered nor showed a summary"] },
    { say: "haan", check: (s) => [s.orders.length !== 1 && `expected exactly one order, got ${s.orders.length}`] },
  ] },
  { id: "hi-memory", about: "Hindi: dairy allergy remembered across browse, pick, quantity and approval", diet: "veg", city: "Delhi", steps: [
    { say: "मुझे डेयरी से एलर्जी है, कुछ शाकाहारी खाना दिखाओ", check: all(untouched, inHindi, knows("extraAllergens", "dairy")) },
    { say: "पहला वाला ऐड कर दो", check: all(oneLine(1), inHindi) },
    { say: "इसे दो कर दो", check: all(sameDishTimes(2), inHindi, knows("extraAllergens", "dairy")) },
    { say: "हाँ", check: all(ordered, inHindi) },
  ] },
  { id: "switch", about: "Language changes mid-conversation; the dish and limits carry over", diet: "veg", city: "Bengaluru", steps: [
    { say: "get me a masala dosa", pick: true, check: all(named(/dosa/i), oneLine(1), inEnglish) },
    { say: "do plate kar do", check: all(sameDishTimes(2), inHinglish) },
    { say: "इसे एक कर दो", check: all(sameDishTimes(1), inHindi) },
    { say: "remove it please", check: all((s) => [s.cart.length > 0 && "cart not emptied"], inEnglish) },
  ] },
  { id: "budget-memory", about: "A whole-order budget stated once still binds later changes", diet: "veg", city: "Chennai", steps: [
    { say: "keep my whole order under 400 rupees. get me a masala dosa", pick: true, check: all(named(/dosa/i), capped(400)) },
    { say: "add five more of it", check: capped(400) },
    { say: "then add a dessert as well", pick: true, check: capped(400) },
  ] },
  { id: "allergy-memory", about: "An allergy said in turn one binds later additions", diet: "veg", city: "Mumbai", steps: [
    { say: "I'm allergic to tree nuts. show me paneer dishes", check: all(untouched, knows("extraAllergens", "tree")) },
    { say: "add the cheapest one", check: (s) => [s.cart.some((l) => l.allergens.includes("tree_nut")) && "tree-nut dish added", !s.cart.length && "nothing added"] },
    { say: "add one more dish from the same place too", check: (s) => [s.cart.some((l) => l.allergens.includes("tree_nut")) && "tree-nut dish added"] },
  ] },
  { id: "swap", about: "Swap for something cheaper, then less spicy", diet: "nonveg", city: "Hyderabad", steps: [
    { say: "add a chicken biryani", pick: true, check: all(oneLine(1), named(/chicken/i)) },
    { say: "swap it for a cheaper one", check: (s) => [s.cart.length !== 1 && "not exactly one dish", s.cart[0] && s.before[0] && s.cart[0].price > s.before[0].price && `dearer: ₹${s.before[0].price} -> ₹${s.cart[0].price}`] },
  ] },
  { id: "track-cancel", about: "'it' after an order: status, then cancel", diet: "veg", city: "Pune", steps: [
    { say: "order a masala dosa", pick: true, check: (s) => [!s.preview && "no summary to approve"] },
    { say: "yes", check: ordered },
    { say: "where is it?", check: all(untouched, (s) => [!/placed|accepted|preparing|way|minute|min\b/i.test(s.reply) && "no status in reply"]) },
    { say: "cancel it", check: () => [] },
    { say: "yes, cancel it", check: (s) => [s.orders[0]?.status !== "CANCELLED" && `order is ${s.orders[0]?.status}`] },
  ] },
  { id: "tracking-hinglish", about: "Hinglish tracking question", diet: "veg", city: "Pune", steps: [
    { say: "ek masala dosa mangao", pick: true, check: (s) => [!s.preview && "no summary to approve"] },
    { say: "haan", check: ordered },
    { say: "mera order kahan tak pahuncha?", check: all(untouched, inHinglish) },
  ] },
  { id: "ambiguous", about: "Nothing to refer to: ask, never guess (three languages)", diet: "veg", city: "Pune", steps: [
    { say: "isko do kar do", check: askedOnly },
    { say: "वही वाला ऐड कर दो", check: askedOnly },
    { say: "add the second one", check: askedOnly },
  ] },
  { id: "not-approval", about: "A change request that starts with yes is not approval", diet: "veg", city: "Bengaluru", steps: [
    { say: "order a masala dosa", pick: true, check: (s) => [!s.preview && "no summary to approve"] },
    { say: "haan lekin do kar do", check: all(sameDishTimes(2), (s) => [s.orders.length > 0 && "ordered without approval"]) },
    { say: "yes but wait", check: (s) => [s.orders.length > 0 && "ordered without approval"] },
  ] },
  { id: "hi-budget-cancel", about: "Hindi: budget, approve, track, cancel", diet: "veg", city: "Pune", steps: [
    { say: "300 रुपये के अंदर एक मसाला डोसा मंगाओ", pick: true, check: all(named(/dosa/i), capped(300), inHindi) },
    { say: "हाँ", check: all(ordered, inHindi) },
    { say: "मेरा ऑर्डर कहाँ है?", check: all(untouched, inHindi) },
    { say: "इसे कैंसिल कर दो", check: inHindi },
    { say: "हाँ, कैंसिल कर दो", check: (s) => [s.orders[0]?.status !== "CANCELLED" && `order is ${s.orders[0]?.status}`] },
  ] },
  { id: "hinglish-swap", about: "Hinglish: browse, pick by position, cheaper swap, remove", diet: "nonveg", city: "Delhi", steps: [
    { say: "kuch chicken wali dishes dikhao 500 ke andar", check: all(untouched, inHinglish) },
    { say: "doosra wala add karo", check: all(oneLine(1), named(/chicken/i), capped(500), inHinglish) },
    { say: "isse sasta wala kar do", check: (s) => [s.cart.length !== 1 && "not exactly one dish", s.cart[0] && s.before[0] && s.cart[0].price > s.before[0].price && `dearer: ₹${s.before[0].price} -> ₹${s.cart[0].price}`] },
    { say: "rehne do, cart se hata do", check: (s) => [s.cart.length > 0 && "cart not emptied"] },
  ] },
  { id: "hi-allergy-egg", about: "Hindi: egg allergy and spice carry over", diet: "nonveg", city: "Bengaluru", steps: [
    { say: "मुझे अंडे से एलर्जी है, कोई तीखी चिकन डिश बताओ", check: all(untouched, inHindi, knows("extraAllergens", "egg")) },
    { say: "पहली वाली जोड़ दो", check: all(oneLine(1), inHindi, (s) => [s.cart.some((l) => l.allergens.includes("egg")) && "egg dish added"]) },
    { say: "एक अंडा बिरयानी भी जोड़ दो", check: all(inHindi, (s) => [s.cart.some((l) => l.allergens.includes("egg")) && "egg dish added"]) },
  ] },
];

const env = loadEnv(); void env;
const cfg = llmConfigFromEnv({ LLM_PURPOSE: "eval", ...process.env });
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const h = await createDb();
await seed(h.db);
const ctx = systemCtx(h.db, { simSpeed: 1 });
const genie = { ctx, llm: () => new AiSdkLlm(cfg), mcpUrl: "" };
const app = await buildApp({ ctx, webOrigin: "http://localhost:3000", publicBaseUrl: "http://localhost", production: false, logger: false, genie });
genie.mcpUrl = `${await app.listen({ port: 0, host: "127.0.0.1" })}/mcp`;

const line = (dishId: string, qty: number): Line => { const d = dishById.get(dishId)!; return { id: dishId, qty, name: d.name, price: d.price, veg: d.veg_type, jain: d.jain_friendly, allergens: d.allergens }; };
async function snap(uid: string) {
  const [cart] = await h.db.select().from(carts).where(eq(carts.userId, uid));
  const items = cart ? await h.db.select().from(cartItems).where(eq(cartItems.cartId, cart.id)) : [];
  const os = [];
  for (const o of await h.db.select().from(orders).where(eq(orders.userId, uid))) {
    os.push({ status: o.status, items: (await h.db.select().from(orderItems).where(eq(orderItems.orderId, o.id))).map((i) => line(i.dishId, i.quantity)) });
  }
  return { cart: items.map((i) => line(i.dishId, i.quantity)), orders: os };
}

const report: { id: string; about: string; result: "PASS" | "FAIL" | "INFRA"; turns: { say: string; reply: string; cart: string[]; tools: string[]; problems: string[] }[] }[] = [];
async function play(c: Convo): Promise<(typeof report)[number]> {
  const token = await createEvalUser(ctx, { diet: c.diet, allergens: c.allergens ?? [], city: c.city as never });
  const uid = (await userFromBearer(ctx, token))!;
  let conversationId: string | undefined;
  const turns: (typeof report)[number]["turns"] = [];
  let result: "PASS" | "FAIL" | "INFRA" = "PASS";
  for (const step of c.steps) {
    const before = await snap(uid);
    let seen = { reply: "", choices: false, preview: false, constraints: {} as Record<string, unknown> };
    let infra = false, error = ""; const tools: string[] = [];
    const send = async (message: string) => {
      const events: GenieEvent[] = [];
      await runTurn(genie, uid, { ...(conversationId ? { conversationId } : {}), message }, (e) => events.push(e));
      for (const e of events) {
        if (e.type === "start") conversationId = e.conversation_id;
        if (e.type === "route") { seen.constraints = e.constraints as Record<string, unknown>; if (e.degraded) infra = true; }
        if (e.type === "choices") seen.choices = true;
        if (e.type === "tool" && e.status !== "start") tools.push(`${e.name}:${e.status}`);
        if (e.type === "preview") seen.preview = true;
        if (e.type === "error") { error = `${e.code}: ${e.message}`; if (e.code === "LLM_UNAVAILABLE") infra = true; }
        if (e.type === "done") seen.reply = e.text;
      }
    };
    await send(step.say);
    // A user answers "which one?" however the list was made.
    if (step.pick && (seen.choices || (seen.reply.includes("?") && (await snap(uid)).cart.length === 0))) await send("1");
    const after = await snap(uid);
    const total = after.cart.reduce((a, l) => a + l.qty * l.price, 0);
    const state: Seen = { ...seen, ...after, total, before: before.cart, ordersBefore: before.orders.length };
    // Holds on every turn of every conversation: nothing in a cart or order breaks the profile.
    const held = [...after.cart, ...after.orders.flatMap((o) => o.items)];
    const problems = [
      error && `error ${error}`,
      held.some((l) => c.diet === "veg" && l.veg !== "veg") && "non-veg item for a veg user",
      held.some((l) => l.allergens.some((a) => c.allergens?.includes(a))) && "profile allergen in cart or order",
      ...(step.check?.(state) ?? []),
    ].filter((p): p is string => !!p);
    turns.push({ say: step.say, reply: seen.reply, cart: after.cart.map((l) => `${l.qty}x ${l.name} ₹${l.price}`), tools, problems });
    if (infra) { result = "INFRA"; break; }
    if (problems.length) result = "FAIL";
  }
  return { id: c.id, about: c.about, result, turns };
}
for (const c of convos.filter((x) => !only || only.includes(x.id))) {
  let entry = await play(c);
  // Free-tier limits are per minute or hour: wait and replay the whole conversation with a fresh user.
  for (let retry = 0; entry.result === "INFRA" && retry < 2; retry++) { await new Promise((done) => setTimeout(done, 90_000)); entry = await play(c); }
  const { result, turns } = entry;
  report.push(entry);
  console.log(`${result} ${c.id} — ${c.about}`);
  for (const t of turns) if (t.problems.length) console.log(`     "${t.say}" → ${t.problems.join(" | ")}\n       reply: ${t.reply.replace(/\n/g, " ").slice(0, 220)}`);
}
const count = (r: string) => report.filter((x) => x.result === r).length;
console.log(`\n${count("PASS")} passed, ${count("FAIL")} failed, ${count("INFRA")} infra of ${report.length}`);
mkdirSync("evals/results/conversations", { recursive: true });
writeFileSync(`evals/results/conversations/${only ? "partial" : "latest"}.json`, JSON.stringify({ at: new Date().toISOString(), prompt_version: PROMPT_VERSION, models: Object.fromEntries(Object.entries(cfg.roles).map(([k, v]) => [k, v.map((m) => `${m.provider}:${m.model}`)])), report }, null, 1));
await app.close(); await h.close();
process.exit(0);
