import { ALLERGENS, type Allergen } from "./types.js";

/**
 * Alias table → canonical dataset allergen(s). Deliberately conservative:
 * ambiguous terms expand to every plausible allergen ("nuts" → peanut + tree_nut).
 */
const ALIASES: Record<string, Allergen[]> = {
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"], "lactose intolerant": ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"], maida: ["gluten"],
  soy: ["soy"], soya: ["soy"], soybean: ["soy"], soybeans: ["soy"],
  peanut: ["peanut"], peanuts: ["peanut"], groundnut: ["peanut"], groundnuts: ["peanut"],
  tree_nut: ["tree_nut"], treenut: ["tree_nut"], "tree nut": ["tree_nut"], "tree nuts": ["tree_nut"], "tree-nut": ["tree_nut"],
  almond: ["tree_nut"], almonds: ["tree_nut"], cashew: ["tree_nut"], cashews: ["tree_nut"],
  walnut: ["tree_nut"], walnuts: ["tree_nut"], pistachio: ["tree_nut"], pistachios: ["tree_nut"], hazelnut: ["tree_nut"],
  nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"],
  treenuts: ["tree_nut"], pecan: ["tree_nut"], pecans: ["tree_nut"], "dry fruit": ["tree_nut"], "dry fruits": ["tree_nut"],
  paneer: ["dairy"], cheese: ["dairy"], butter: ["dairy"], ghee: ["dairy"], cream: ["dairy"], curd: ["dairy"], yogurt: ["dairy"], yoghurt: ["dairy"],
  atta: ["gluten"], semolina: ["gluten"], suji: ["gluten"], rava: ["gluten"], coeliac: ["gluten"], celiac: ["gluten"],
  tofu: ["soy"], "soy sauce": ["soy"], "soya sauce": ["soy"],
  "cashew nut": ["tree_nut"], "cashew nuts": ["tree_nut"], "almond nuts": ["tree_nut"], "almond milk": ["tree_nut"],
  "peanut butter": ["peanut"], "peanut oil": ["peanut"], "groundnut oil": ["peanut"], "soy milk": ["soy"], "soya milk": ["soy"],
  // Hinglish / Hindi, as people say them out loud
  moongphali: ["peanut"], mungfali: ["peanut"], moongfali: ["peanut"], "मूंगफली": ["peanut"], badam: ["tree_nut"], kaju: ["tree_nut"], akhrot: ["tree_nut"], pista: ["tree_nut"],
  doodh: ["dairy"], dahi: ["dairy"], "दूध": ["dairy"], anda: ["egg"], ande: ["egg"], "अंडा": ["egg"], gehu: ["gluten"], gehun: ["gluten"], jhinga: ["shellfish"],
  egg: ["egg"], eggs: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], prawns: ["shellfish"], shrimp: ["shellfish"],
  crab: ["shellfish"], lobster: ["shellfish"], seafood: ["shellfish"],
  crustacean: ["shellfish"], crustaceans: ["shellfish"], mollusc: ["shellfish"], molluscs: ["shellfish"], mollusk: ["shellfish"], mollusks: ["shellfish"],
  squid: ["shellfish"], oyster: ["shellfish"], oysters: ["shellfish"], mussel: ["shellfish"], mussels: ["shellfish"], clam: ["shellfish"], clams: ["shellfish"],
};

export interface NormalizedAllergens {
  canonical: Allergen[];
  /** Terms we could not map. Surfaced to the user; never silently dropped. */
  unknown: string[];
}

/** "I have no allergies", not an allergen. */
const NONE = new Set(["none", "nothing", "nil", "na", "n/a", "no allergy", "no allergies", "no known allergies"]);
/** Words around an allergen that do not change which one is meant: "severe peanut allergy" → "peanut". */
const FILLER = /\b(severe|mild|serious|highly|anaphylaxis|anaphylactic|allergy|allergies|allergic|intolerance|intolerant|free|products?|any|all|to|no|avoid|a|an|i|am|have)\b/g;

function lookup(term: string): Allergen[] | undefined {
  const hit = ALIASES[term] ?? ALIASES[term.replace(/[ -]/g, "_")];
  return Array.isArray(hit) ? hit : undefined;
}

export function normalizeAllergens(input: readonly string[]): NormalizedAllergens {
  const out = new Set<Allergen>();
  const unknown: string[] = [];
  for (const raw of input) {
    const key = raw.trim().toLowerCase().replace(/\s+/g, " ");
    if (!key || NONE.has(key)) continue;
    const exact = lookup(key);
    if (exact) { exact.forEach((a) => out.add(a)); continue; }
    // A phrase or a list in one string. Every part must be understood, otherwise the term stays unknown (never silently dropped).
    const parts = key.split(/[,;&+/]|\band\b/)
      .map((p) => p.replace(FILLER, " ").replace(/[^\p{L}\p{M}_ -]/gu, " ").replace(/(^|\s)-+|-+(\s|$)/g, " ").replace(/\s+/g, " ").trim()).filter((p) => p && !NONE.has(p));
    let understood = parts.length > 0;
    for (const part of parts) {
      const hit = lookup(part);
      if (hit) hit.forEach((a) => out.add(a));
      else understood = false;
    }
    if (!understood) unknown.push(raw);
  }
  return { canonical: ALLERGENS.filter((a) => out.has(a)), unknown };
}
