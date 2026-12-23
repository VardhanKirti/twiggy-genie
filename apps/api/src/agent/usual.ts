/**
 * "My usual" is a lookup in the user's own order history, so it is answered by code, not by a model:
 * a model has confused restaurants and treated the phrase "my usual" as the name of a dish.
 */
export interface UsualDish { dish_id: string; name: string; restaurant_id: string; restaurant: string; times: number }

const norm = (t: string) => t.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const USUAL = /\b(?:my|the|mera|meri) usuals?\b(?! (?:budget|address|spice|diet|allerg|city|delivery|time))/;
/** Words that may surround the phrase without changing what is asked for. Anything else (cheaper, not, remove, biryani…) is left to the model. */
const FILLER = new Set(("a again and order orders get me my the usual usuals please pls i want would like to can could you u have same one two three 1 2 3 " +
  "add cart in of from at for now hi hey hello genie thanks thank give send bring lets us do ill need what whats is are show tell which " +
  "mera meri mujhe wala wali chahiye mangao mangwao mangwa do kar karo bhej lao de dena se ka ki bhai yaar").split(" "));
const QUESTION = /^(?:hi |hey |hello )?(?:genie )?(?:whats|what|which|show|tell)\b/;

export interface UsualRequest {
  /** True when the message asks for the usual and nothing more. */
  plain: boolean;
  question: boolean;
  /** A restaurant the user named that may or may not be in their history (their own words, sanitised). */
  from: string | null;
  /** Restaurant ids from history that the message refers to. */
  matched: Set<string>;
}

/** "at 8pm", "from last time": a time or place to deliver, not a restaurant. */
const NOT_A_RESTAURANT = /^(?:\d{1,2} ?(?:am|pm)?$|(?:the )?last\b|yesterday|tonight|night|lunch|dinner|breakfast|home|work|(?:the )?office)/;

export function parseUsual(text: string, history: readonly UsualDish[]): UsualRequest | null {
  const t = norm(text);
  if (!USUAL.test(t)) return null;
  const padded = ` ${t} `;
  const names = new Map(history.map((d) => [d.restaurant_id, norm(d.restaurant)]));
  const clause = /.*\b(?:from|at) (.+?)(?: (?:please|pls|thanks|again|now))*$/.exec(t)?.[1] ?? null;
  const from = clause && !NOT_A_RESTAURANT.test(clause) ? clause : null;
  let matched = [...names].filter(([, n]) => padded.includes(` ${n} `));
  // A shortened name ("Meghana's" for "Meghana Foods") must be a whole-word part of the full one.
  if (!matched.length && from) matched = [...names].filter(([, n]) => ` ${n} `.includes(` ${from} `) || ` ${n} `.includes(` ${from.replace(/s$/, "")} `));
  let rest = t;
  for (const [, n] of matched) rest = rest.replace(n, " ");
  if (from) rest = rest.replace(/\b(?:from|at) .*$/, " ");
  const plain = rest.split(" ").every((w) => !w || FILLER.has(w));
  const raw = /.*\b(?:from|at)\s+([^.,!?;:]+?)(?:\s+(?:please|pls|thanks|again|now))*\s*(?:[.,!?;:]|$)/i.exec(text)?.[1];
  return { plain, question: QUESTION.test(t), from: from && raw ? raw.replace(/[^\p{L}\p{N} '’&()-]/gu, "").slice(0, 60) : null, matched: new Set(matched.map(([id]) => id)) };
}
