import { foodWords, toMenuWords } from "./dish-words.js";

/**
 * "I want fish" has many good answers, so Genie shows them and waits instead of choosing for the user.
 * Deterministic: which dishes are offered, and what "the second one" means, are decided here and not by a model.
 */

/** The user handed the choice to Genie ("best", "cheapest", "any"), or already chose where from ("from Tadka Cafe"). */
const DECIDED = /\b(best|top|highest|cheapest|lowest|fastest|quickest|recommend\w*|surprise|whatever|any|sabse|sast[ai]|from)\b|सबसे|सस्त|बढ़िया|कोई भी| से /i;

export function wantsOptions(userText: string, restaurantNames: string[]): boolean {
  if (DECIDED.test(userText)) return false;
  const said = userText.toLowerCase();
  return !restaurantNames.some((n) => said.includes(n.toLowerCase().replace(/\s+\d+$/, "")));
}

export interface Option { dish_id: string; name: string; restaurant: string; price_inr: number; rating: number; eta_minutes: number | null }
type Found = { name: string; dishes?: { dish_id: string; name: string; price_inr: number; rating: number; eta_minutes: number | null }[] }[];

/** Up to five matches of the named dish: every restaurant's best first, then more, listed restaurant by restaurant. */
export function pickOptions(results: Found, query: string, maxPriceInr: number): Option[] {
  const words = query.toLowerCase().split(/\s+/).map((w) => w.replace(/(?<=\w{3})s$/, "")).filter(Boolean);
  const perRestaurant = results.map((r) => {
    const seen = new Set<string>();
    return (r.dishes ?? [])
      .filter((d) => d.price_inr <= maxPriceInr && words.every((w) => d.name.toLowerCase().includes(w) || d.name.toLowerCase().replace(/ /g, "").includes(w)))
      .sort((a, b) => b.rating - a.rating || a.price_inr - b.price_inr)
      .filter((d) => !seen.has(d.name) && !!seen.add(d.name))
      .map((d) => ({ dish_id: d.dish_id, name: d.name, restaurant: r.name, price_inr: d.price_inr, rating: d.rating, eta_minutes: d.eta_minutes }));
  });
  const out: { o: Option; r: number }[] = [];
  for (let rank = 0; out.length < 5 && perRestaurant.some((l) => rank < l.length); rank++)
    perRestaurant.forEach((l, r) => { if (l[rank] && out.length < 5) out.push({ o: l[rank]!, r }); });
  return out.sort((a, b) => a.r - b.r).map((x) => x.o);
}

// Speech recognition often clips or inflects the word ("चौथ", "चौथी"), so those count too.
const ORDINALS = [
  "1 1st first pehla pahla pehle pehli १ पहला पहले पहली पहल", "2 2nd second doosra dusra doosre dusri २ दूसरा दूसरे दूसरी दूसर",
  "3 3rd third teesra tisra teesri ३ तीसरा तीसरे तीसरी तीसर", "4 4th fourth chauth chautha chauthe chauthi ४ चौथा चौथे चौथी चौथ",
  "5 5th fifth paanchva panchva paanchvi ५ पांचवां पांचवा पांचवीं पांचवी पाँचवाँ पाँचवा पाँचवीं",
].map((w) => w.split(" "));
/** "चार" or "four" alone is a pick; inside a sentence it is a quantity, and "दो" is also "give". */
const COUNTS = ["one एक ek", "two दो do", "three तीन teen", "four चार char chaar", "five पांच पाँच paanch panch"].map((w) => w.split(" "));
const FILLER = new Set(("the one option number add order please pls i want ill take wala wali vala karo kar do mujhe mera " +
  "वाला वाली वाले कर करो दो दीजिए नंबर ऐड एड आर्डर ऑर्डर मुझे चाहिए जोड़ जोड़ो डाल डालो jod jodo daal dalo").split(" "));

// Only a complete request to pack the selected dish counts. Keep negations, quantities and other food words intact.
const PACK_REQUEST = /(?:^| )(?:pack|पैक|पेक) (?:kar do|kar dijiye|kardo|karo|कर दो|कर दीजिए|कर दीजिये|करो)(?= (?:please|pls|जी|कृपया)$|$)/u;
/** "2", "चार", "the second one", "doosra wala" → its position. Anything that says more than a position returns null and is read normally. */
export function choiceIndex(text: string, count: number): number | null {
  if (/[?？؟]/u.test(text)) return null;
  const clean = text.toLowerCase().replace(/[’']/g, "").split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).join(" ");
  const words = clean.replace(PACK_REQUEST, "").replace(/^no (?=[1-5१-५](?: |$))/u, "number ").split(" ").filter(Boolean);
  // A cardinal followed by "wala" refers to the numbered option. "चार प्लेट" is a quantity.
  if (words.length === 2 && /^(?:wala|wali|vala|वाला|वाली|वाले)$/u.test(words[1]!)) words.pop();
  const position = (lists: string[][], w: string) => lists.findIndex((l) => l.includes(w));
  const alone = words.filter((w) => w !== "number" && w !== "नंबर");
  const spoken = alone.length === 1 ? position(COUNTS, alone[0]!) : -1;
  const hits = words.map((w) => position(ORDINALS, w)).filter((i) => i >= 0);
  const rest = words.filter((w) => !FILLER.has(w) && position(ORDINALS, w) < 0);
  const at = spoken >= 0 ? spoken : hits.length === 1 && !rest.length ? hits[0]! : -1;
  return at >= 0 && at < count ? at : null;
}

/**
 * While "empty the cart for this dish?" is open: does a longer reply ask for exactly that ("add the new restaurant's one")?
 * Never when it says no, or names food the offered dish does not contain.
 */
export function wantsSwap(text: string, dishName: string): boolean {
  if (/\b(no|not|dont|don't|nahi|nahin|mat|keep)\b|नहीं|नही|मत|रहने/i.test(text)) return false;
  if (!/\b(new|naya|nayi|replace|clear|empty|hata\w*|khali)\b|नया|नए|नई|खाली|हटा|साफ|बदल/i.test(text)) return false;
  const dish = dishName.toLowerCase();
  return foodWords(text).every((w) => dish.includes(w));
}

const ORDERING = /\b(?:order|add|mangao|mangwao|chahiye)\b|[ऑआ]र्डर|ऐड|एड|मंगा|चाहिए/i;
/** Words an order can carry without changing what is ordered. Counts above one and every negation are deliberately absent. */
const ORDER_WORDS = new Set(("ok okay acha accha a an the one ek from at se ka ki ke order add kar karo please pls me i want get mujhe chahiye mangao mangwao wala wali " +
  "अच्छा ठीक तो एक से का की के वाला वाली आर्डर ऑर्डर ऐड एड कर करो कीजिए प्लीज़ मुझे चाहिए मंगाओ").split(" "));
const NEGATION = /^(?:no|not|dont|without|nahi|nahin|mat|bina|नहीं|नही|मत|बिना)$/u;

/**
 * "one biryani combo from Chaat Corner 44, order it": a dish already shown, named with its kitchen's number.
 * Speech recognition mangles kitchen names across scripts, so the number identifies the kitchen among those shown.
 * Anything else in the sentence (a limit, a count, a negation, an unknown food) returns null and is read normally.
 */
export function namedPick(text: string, dishes: Record<string, { name: string; restaurantId: string }>, restaurants: Record<string, string>): string | null {
  if (!ORDERING.test(text)) return null;
  const words = toMenuWords(text).split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  const kitchens = words.flatMap((w, at) => Object.entries(restaurants).filter(([, name]) => name.endsWith(` ${w}`)).map(([id]) => ({ id, at })));
  if (kitchens.length !== 1) return null;
  const { id, at } = kitchens[0]!;
  const food = new Set(foodWords(text));
  // Up to two words before the number are the kitchen's name, however they were heard.
  const rest = words.filter((w, i) => i !== at && !(i >= at - 2 && i < at && !food.has(w) && !ORDER_WORDS.has(w) && !NEGATION.test(w)));
  // "kar do" ends an order; "do biryani" asks for two.
  if (!food.size || !rest.every((w, i) => food.has(w) || ORDER_WORDS.has(w) || ((w === "do" || w === "दो") && /^(?:kar|add|order|कर)$/u.test(rest[i - 1] ?? "")))) return null;
  const hits = Object.entries(dishes).filter(([, d]) => d.restaurantId === id && [...food].every((w) => d.name.toLowerCase().includes(w)));
  return hits.length === 1 ? hits[0]![0] : null;
}
