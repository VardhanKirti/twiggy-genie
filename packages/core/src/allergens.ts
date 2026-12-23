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
  // Hinglish / Hindi, as people say them out loud
  moongphali: ["peanut"], mungfali: ["peanut"], moongfali: ["peanut"], "मूंगफली": ["peanut"], badam: ["tree_nut"], kaju: ["tree_nut"], akhrot: ["tree_nut"], pista: ["tree_nut"],
  doodh: ["dairy"], dahi: ["dairy"], "दूध": ["dairy"], anda: ["egg"], ande: ["egg"], "अंडा": ["egg"], gehu: ["gluten"], gehun: ["gluten"], jhinga: ["shellfish"],
  egg: ["egg"], eggs: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], prawns: ["shellfish"], shrimp: ["shellfish"],
  crab: ["shellfish"], lobster: ["shellfish"], seafood: ["shellfish"],
};

export interface NormalizedAllergens {
  canonical: Allergen[];
  /** Terms we could not map. Surfaced to the user; never silently dropped. */
  unknown: string[];
}

export function normalizeAllergens(input: readonly string[]): NormalizedAllergens {
  const out = new Set<Allergen>();
  const unknown: string[] = [];
  for (const raw of input) {
    const key = raw.trim().toLowerCase().replace(/\s+/g, " ");
    if (!key) continue;
    const hit = ALIASES[key] ?? ALIASES[key.replace(/[ -]/g, "_")];
    if (Array.isArray(hit)) hit.forEach((a) => out.add(a));
    else unknown.push(raw);
  }
  return { canonical: ALLERGENS.filter((a) => out.has(a)), unknown };
}
