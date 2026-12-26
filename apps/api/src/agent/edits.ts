/**
 * Small follow-ups that have exactly one meaning ("make it two", "इसे हटा दो", "the cheapest one") are decided here, not by
 * a model: models sometimes said they had done them without doing it. Only a whole message counts; anything more is read normally.
 */
export type CartEdit = { kind: "set"; n: number } | { kind: "add"; n: number } | { kind: "remove" };

const NUMBERS = ["one ek एक", "two do दो", "three teen तीन", "four char chaar चार", "five paanch panch पांच पाँच", "six chhe chah छह छः", "seven saat सात", "eight aath आठ", "nine nau नौ", "ten das दस"]
  .map((w) => w.split(" "));
const number = (w: string): number | null => {
  const n = /^\d{1,2}$/.test(w) ? Number(w) : NUMBERS.findIndex((l) => l.includes(w)) + 1;
  return n >= 1 && n <= 25 ? n : null;
};
const words = (text: string) => text.toLowerCase().replace(/[’']/g, "").split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);

/** Politeness and hedges that change nothing about the instruction. */
const SOFT = new Set("please pls plz actually ok okay yes but haan han lekin ji bhai yaar now then just कृपया हाँ हां लेकिन अब ज़रा जरा".split(" "));
const IT = "(?:it|that|this|isko|ise|isse|usko|ye|yeh|इसे|इसको|उसे|ये|यह)";
const VERB = "(?: (?:kar do|kar dijiye|kardo|karo|कर दो|कर दीजिए|करो))";
const SET = [
  new RegExp(`^(?:make|change|set|update) (?:${IT} )?(?:to |into )?(\\S+)$`, "u"),
  new RegExp(`^${IT} (?:ko )?(\\S+)(?: plates?| प्लेट)?${VERB}$`, "u"),
  new RegExp(`^(\\S+) (?:plates?|प्लेट)${VERB}$`, "u"),
];
const ADD = [
  new RegExp(`^(?:add |order |get )?(\\S+) (?:more|aur|और)(?: of)?(?: ${IT}| these| them)?${VERB}?$`, "u"),
  new RegExp(`^(\\S+) (?:aur|और) (?:add |daal |डाल |जोड़ )?(?:kar do|karo|do|कर दो|करो|दो)$`, "u"),
];
const REMOVE = [
  new RegExp(`^(?:remove|delete|drop) (?:${IT}|the dish|the item)(?: from (?:my |the )?cart)?$`, "u"),
  new RegExp(`^(?:rehne do |रहने दो )?(?:${IT} |cart se |कार्ट से )*(?:hata|hatao|nikal|nikaal|हटा|निकाल|हटाओ)(?: (?:do|dijiye|दो|दीजिए))?$`, "u"),
];

export function parseEdit(text: string): CartEdit | null {
  if (/[?？؟]/u.test(text)) return null;
  const s = words(text).filter((w) => !SOFT.has(w)).join(" ");
  if (!s) return null;
  if (REMOVE.some((re) => re.test(s))) return { kind: "remove" };
  for (const [kind, patterns] of [["add", ADD], ["set", SET]] as const) {
    for (const re of patterns) {
      const n = number(re.exec(s)?.[1] ?? "");
      if (n) return { kind, n };
    }
  }
  return null;
}

const CHEAPEST = /^(?:(?:add|order|get|take) )?(?:the )?cheapest(?: one)?(?: (?:add|please))?$|^(?:sabse )?sast[ae](?: wal[aie])?(?: (?:add|mangao|order))?(?: karo| kar do| do)?$|^(?:सबसे )?सस्त[ाी](?: वाल[ाी])?(?: (?:ऐड|एड|ऑर्डर|जोड़))?(?: करो| कर दो| दो)?$/u;
export const wantsCheapest = (text: string): boolean => CHEAPEST.test(words(text).filter((w) => !SOFT.has(w)).join(" "));

/** "show me" / "dikhao" asks to see dishes. Models sometimes treated it as an order and filled the cart. */
export function onlyBrowsing(text: string): boolean {
  if (/\b(order|add|mangao|mangwao|mangwa|buy)\b|ऑर्डर|आर्डर|जोड़|मंगा|ऐड/i.test(text)) return false;
  return /^\s*(?:please )?(?:show|list|suggest)\b|\b(?:dikhao|dikhaiye|batao|bataiye)\b|दिखाओ|दिखाइए|बताओ|बताइए/i.test(text);
}

/** An explicit instruction to cancel an order, in any of the three languages, and not a question or a "don't". */
export function asksToCancel(text: string): boolean {
  if (/[?？؟]/u.test(text)) return false;
  if (!/\bcancel\b|\bradd\b|कैंसिल|कैंसल|रद्द/i.test(text)) return false;
  return !/\b(?:do not|don.t|never|should i|can i|how to|mat|nahi|nahin|kaise)\b|मत|नहीं|कैसे/i.test(text);
}

/** "add a chicken biryani" names something to put in the cart; models sometimes only listed options for it. */
export const asksToAdd = (text: string): boolean =>
  !onlyBrowsing(text) && /^\s*(?:please )?(?:add|order|get me)\b|\b(?:mangao|mangwao|add karo|add kar do|order karo|order kar do)\b|ऐड कर|मंगाओ|[ऑआ]र्डर कर/i.test(text);

/** "order it", "add kar do": says to go ahead without saying with what. */
export const goAheadWithoutSaying = (text: string): boolean => /^(?:(?:order|add)(?: it| this| that)?(?: karo| kar do)?|(?:place (?:the |my )?order|checkout|check out)|जोड़ दो|[ऑआ]र्डर कर दो)$/u.test(words(text).filter((w) => !SOFT.has(w)).join(" "));

const ABOUT_ORDER = new Set(("it that this my the order please yes kar do karo isko ise usko mera " +
  "इसे इसको उसे ये यह मेरा ऑर्डर आर्डर कर दो करो हाँ हां जी haan han ji").split(" "));
/** A cancel instruction about the order itself, naming nothing else. */
export const cancelsTheOrder = (text: string): boolean =>
  asksToCancel(text) && words(text).every((w) => ABOUT_ORDER.has(w) || ["cancel", "radd", "कैंसिल", "कैंसल", "रद्द"].includes(w));

const WHERE = [
  /^(?:where is|wheres|where s|track)(?: (?:it|my order|the order|my food))?(?: now)?$/,
  /^(?:mera |my )?order (?:kahan|kaha|kidhar) (?:hai|tak pahuncha|pahuncha)$/,
  /^(?:kahan|kaha) (?:hai|pahuncha)(?: mera)? order$/,
  /^(?:मेरा )?(?:ऑर्डर|आर्डर) (?:कहाँ|कहां|किधर) (?:है|पहुँचा|पहुंचा|तक पहुँचा|तक पहुंचा)$/u,
];
export const asksWhereOrderIs = (text: string): boolean => WHERE.some((re) => re.test(words(text).join(" ")));

export type Swap = "cheaper" | "milder";
/** A named edit must resolve to exactly one line. Match whole words so "rice" never selects "price". */
export function namedSwap(text: string, lines: { name: string }[]) {
  const match = /^(?:swap|change|replace) (?:the |my )?(.+?) (?:for|with|to) (?:something |a |one |the )?(cheaper|less spicy|milder)(?: one)?$/.exec(words(text).join(" "));
  if (!match) return null;
  const target = ` ${match[1]} `;
  const matches = lines.flatMap((line, index) => ` ${words(line.name).join(" ")} `.includes(target) ? [index] : []);
  return { index: matches.length === 1 ? matches[0]! : null, by: match[2] === "cheaper" ? "cheaper" as const : "milder" as const };
}
const SWAP = [
  /^(?:(?:swap|change|replace) (?:it|that|this) )?(?:(?:for|with|to) )?(?:(?:something|a|one|the) )?(cheaper|less spicy|milder)(?: one)?(?: instead)?$/,
  /^(?:(?:isse|isko|ise|usse) )?(sasta|kam teekha|kam tikha)(?: wala| wali)?(?: (?:kar do|kardo|karo|do|chahiye|laga do))?$/,
  /^(?:(?:इससे|इसको|इसे|उससे) )?(सस्ता|सस्ती|कम तीखा|कम तीखी)(?: वाला| वाली)?(?: (?:कर दो|करो|दो|दीजिए|चाहिए))?$/u,
];
/** "swap it for something less spicy", "isse sasta wala kar do": which way to swap, or null. */
export function parseSwap(text: string): Swap | null {
  const s = words(text).filter((w) => !SOFT.has(w)).join(" ");
  for (const re of SWAP) { const m = re.exec(s)?.[1]; if (m) return /cheaper|sast|सस्त/.test(m) ? "cheaper" : "milder"; }
  return null;
}

export interface MenuDish { dish_id: string; name: string; veg_type: string; price_inr: number; spice_level: number; rating: number; orderable: boolean }
/** The replacement from the same restaurant: the same dish in another variant first, never a different diet type. */
export function pickSwap(menu: MenuDish[], currentId: string, by: Swap): MenuDish | null {
  const now = menu.find((d) => d.dish_id === currentId);
  if (!now) return null;
  const base = (n: string) => n.replace(/\s*\([^)]*\)$/, "");
  const better = menu.filter((d) => d.orderable && d.dish_id !== currentId && d.veg_type === now.veg_type && (by === "cheaper" ? d.price_inr < now.price_inr : d.spice_level < now.spice_level));
  const same = better.filter((d) => base(d.name) === base(now.name));
  return (same.length ? same : better).sort((a, b) => b.rating - a.rating || a.price_inr - b.price_inr)[0] ?? null;
}
