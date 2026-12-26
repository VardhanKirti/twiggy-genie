import { normalizeAllergens } from "@twiggy/core";

/** Foods people are allergic to that the dataset does not label. */
const UNLABELLED_FOODS = /^(?:sesame|til|mustard|fish|avocado|coconut|mango|kiwi|banana|strawberry|pineapple|citrus|tomato|potato|brinjal|mushroom|corn|maize|celery|lupin|sulphites?|sulfites?|chickpeas?|lentils?|garlic|onion|chocolate|honey)$/;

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
  const ingredients = new Set<string>();
  // "doodh ki allergy", "peanut se bahut allergy", "मूंगफली की एलर्जी": the little words in between are not the allergen.
  const mentions = /(?:^|[\s,])([\p{L}\p{M}_-]+(?:\s+nuts?)?)(?:\s+(?:ki|ka|ke|se|की|का|के|से))?(?:\s+(?:bahut|zyada|बहुत|ज़्यादा))?\s*(?:-\s*|\s+)(?:allerg(?:y|ies|ic)|anaphylaxis|intoleran(?:t|ce)|free|एलर्जी)(?=$|[^\p{L}\p{M}])/gu;
  for (const m of words.matchAll(mentions)) {
    const term = m[1]!;
    // The allergy suffix applies to the whole coordinated list, not just its last noun.
    let prefix = words.slice(0, m.index).trimEnd();
    while (prefix) {
      const previous = /([\p{L}\p{M}_-]+(?:\s+nuts?)?)\s*(?:,|&|\b(?:and|aur)\b|और)\s*$/u.exec(prefix);
      if (!previous) break;
      const known = normalizeAllergens([previous[1]!]).canonical;
      if (!known.length) break;
      known.forEach(a => allergies.add(a));
      prefix = prefix.slice(0, previous.index).trimEnd();
    }
    // Only a food can be an allergy. "allergy info", "allergy free" or "seasonal allergies" must not empty the menu;
    // a real food the catalogue does not label still does, so it is never silently ignored.
    const known = normalizeAllergens([term]).canonical;
    if (known.length) known.forEach(a => allergies.add(a));
    else if (UNLABELLED_FOODS.test(term) && !/\bfree\b/.test(m[0])) allergies.add(term);
  }
  const exclusions = /\b(no|without|avoid|exclude|allergic to|allergy to|anaphylaxis to|bina)\s+([\p{L}\p{M}_-]+(?:\s+(?!(?:and|aur|no|without|avoid|exclude|bina|allergic|allergy)\b)[\p{L}\p{M}_-]+){0,3})/gu;
  const joined = words.replace(/\b(no|without|avoid|exclude|allergic to|allergy to|anaphylaxis to|bina)\s+([^.!?;]+)/gu, (_, prefix: string, list: string) =>
    prefix + " " + list.replace(/(?:,|\b(?:and|aur)\b|&|और)\s*(?=(?:tree nuts?|peanuts?|nuts?|dairy|milk|gluten|wheat|soy|soya|eggs?|shellfish|prawns?|shrimp|sesame|mustard|fish|cashews?|almonds?|groundnuts?|moongphali|moongfali|mungfali|doodh|dahi|badam|kaju)\b)/gu, ` ${prefix} `));
  for (const m of joined.matchAll(exclusions)) {
    const phrase = m[2]!.split(/\s+(?:in|on|for|please|and|but|with|under|below|within|no|without|avoid|exclude)\b/)[0]!;
    const normalized = normalizeAllergens([phrase]);
    if (normalized.canonical.length) {
      normalized.canonical.forEach(a => allergies.add(a));
      continue;
    }
    const first = phrase.replace(/^(?:any|severe) /, "").split(" ")[0]!;
    if (/^(?:anything|nothing|any|something|food|foods|the|a|an|my|that|this|it|these|those)$/.test(first)) continue;
    const known = normalizeAllergens([first]).canonical;
    if (known.length) known.forEach(a => allergies.add(a));
    else if (/^(?:onion|garlic)$/.test(first) && !m[1]!.startsWith("allerg")) ingredients.add(first);
    else if (/^(?:sesame|mustard|fish|til)$/.test(first) || m[1]!.startsWith("allerg")) allergies.add(first);
  }
  const diet: "jain" | "veg" | undefined = /\bjain\b/.test(words) ? "jain" : /\b(?:veg|vegetarian|shakahari)\b/.test(words.replace(/\bnon[ -]?veg(?:etarian)?\b/g, "")) ? "veg" : undefined;
  const eta = words.match(/\b(\d{1,3})\s*(?:min(?:ute)?s?)\b|\b(\d{1,3})\s*मिनट/u);
  const minutes = Number(eta?.[1] ?? eta?.[2]);
  return { price, perDish, allergies: [...allergies], ingredients: [...ingredients], diet, maxEtaMinutes: minutes > 0 ? minutes : undefined };
}

