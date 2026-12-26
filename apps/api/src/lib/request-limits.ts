import { normalizeAllergens } from "@twiggy/core";

/** Read explicit limits independently of the router. Durations, quantities and per-dish prices are separate. */
export function statedLimits(text: string) {
  const words = text.toLowerCase().replace(/(\d),(?=\d)/g, "$1");
  const caps: number[] = [];
  const amount = /\b(?:budget|under|below|within|less than|at most|maximum|max|up to|upto|not more than|limit|total)\s*(?:(?:is|of|at|to|ka|hai|only)\s*)?[:=]?\s*(?:only\s+)?(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)(?!\d|\.\d|\s*(?:min(?:ute)?s?|hours?|km|people|plates?)\b)/gi;
  const currency = /(?:₹|\brs\.?|\binr)\s*(\d+(?:\.\d{1,2})?)(?!\d|\.\d)/gi;
  const hinglish = /\b(\d+)(?:\s*(?:rupees?|rupaye?|rs\.?|रुपये|रुपए|रुपया|₹))?\s*(?:ke (?:andar|neeche)|se (?:kam|zyada nahi)|tak\b|के अंदर|से कम|तक)/gu;
  for (const pattern of [amount, currency, hinglish]) {
    for (const m of words.matchAll(pattern)) caps.push(Number(m[1]));
  }
  const perDish = /\b(?:per (?:dish|item|plate|person)|each|a piece)\b/.test(words);
  const price = caps.length ? Math.min(...caps) : undefined;
  const allergies = new Set<string>();
  const mentions = /(?:^|[\s,])([\p{L}\p{M}_-]+(?:\s+nuts?)?)\s*(?:-\s*|\s+)(?:allerg(?:y|ies|ic)|intoleran(?:t|ce)|free|se allergy|से एलर्जी)(?=$|[^\p{L}\p{M}])/gu;
  for (const m of words.matchAll(mentions)) {
    const term = m[1]!;
    if (/^(?:no|known|have|an|a|any|my|food|the|i|am|is|with|without|severe|mild|allergy)$/i.test(term)) continue;
    const known = normalizeAllergens([term]).canonical;
    if (known.length) known.forEach(a => allergies.add(a));
    else if (!/\bfree\b/.test(m[0])) allergies.add(term);
  }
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
    else if (/^(?:sesame|mustard|fish|til|onion|garlic)$/.test(first) || m[1]!.startsWith("allerg")) allergies.add(first);
  }
  const diet: "jain" | "veg" | undefined = /\bjain\b/.test(words) ? "jain" : /\b(?:veg|vegetarian|shakahari)\b/.test(words.replace(/\bnon[ -]?veg(?:etarian)?\b/g, "")) ? "veg" : undefined;
  const eta = words.match(/\b(\d{1,3})\s*(?:min(?:ute)?s?)\b|\b(\d{1,3})\s*मिनट/u);
  const minutes = Number(eta?.[1] ?? eta?.[2]);
  return { price, perDish, allergies: [...allergies], diet, maxEtaMinutes: minutes > 0 ? minutes : undefined };
}

