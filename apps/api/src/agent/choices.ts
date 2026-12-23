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
      .filter((d) => d.price_inr <= maxPriceInr && words.every((w) => d.name.toLowerCase().includes(w)))
      .sort((a, b) => b.rating - a.rating || a.price_inr - b.price_inr)
      .filter((d) => !seen.has(d.name) && !!seen.add(d.name))
      .map((d) => ({ dish_id: d.dish_id, name: d.name, restaurant: r.name, price_inr: d.price_inr, rating: d.rating, eta_minutes: d.eta_minutes }));
  });
  const out: { o: Option; r: number }[] = [];
  for (let rank = 0; out.length < 5 && perRestaurant.some((l) => rank < l.length); rank++)
    perRestaurant.forEach((l, r) => { if (l[rank] && out.length < 5) out.push({ o: l[rank]!, r }); });
  return out.sort((a, b) => a.r - b.r).map((x) => x.o);
}

const ORDINALS = [
  ["1", "1st", "first", "pehla", "pahla", "पहला", "पहले"], ["2", "2nd", "second", "doosra", "dusra", "दूसरा", "दूसरे"],
  ["3", "3rd", "third", "teesra", "तीसरा", "तीसरे"], ["4", "4th", "fourth", "chautha", "चौथा", "चौथे"], ["5", "5th", "fifth", "paanchva", "पांचवां", "पाँचवाँ"],
];
const FILLER = new Set(["the", "one", "option", "number", "no", "add", "order", "please", "pls", "i", "want", "ill", "take", "wala", "wali", "vala", "karo", "kar", "do", "वाला", "वाली", "कर", "दो", "नंबर"]);

/** "2", "the second one", "doosra wala" → 1. Anything that says more than a position returns null and is read normally. */
export function choiceIndex(text: string, count: number): number | null {
  const words = text.toLowerCase().replace(/[’']/g, "").split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  const hits = words.map((w) => ORDINALS.findIndex((o) => o.includes(w))).filter((i) => i >= 0);
  const rest = words.filter((w) => !FILLER.has(w) && !ORDINALS.some((o) => o.includes(w)));
  return hits.length === 1 && !rest.length && hits[0]! < count ? hits[0]! : null;
}
