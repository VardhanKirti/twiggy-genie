import { z } from "zod";

/** Request-level constraints stated by the user in conversation. They can only tighten the profile. */
export const ConstraintsSchema = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
  extraAllergens: z.array(z.string()).default([]),
  maxTotalInr: z.number().positive().optional(),
  maxPriceInr: z.number().positive().optional(),
  maxEtaMinutes: z.number().positive().optional(),
  minSpice: z.number().int().min(0).max(5).optional(),
  maxSpice: z.number().int().min(0).max(5).optional(),
  cuisine: z.string().optional(),
  query: z.string().optional(),
});
export type Constraints = z.infer<typeof ConstraintsSchema>;

export const PendingSchema = z.object({
  reviewTurnId: z.string().optional(),
  confirmationId: z.string(), cartVersion: z.number(), totalInr: z.number(),
  requires: z.array(z.string()), expiresAt: z.string(),
  /** 'preview' = waiting for first approval; 'ack' = high-value/over-budget second consent requested */
  stage: z.enum(["preview", "ack"]).default("preview"),
});
export type Pending = z.infer<typeof PendingSchema>;

export const StateSchema = z.object({
  constraints: ConstraintsSchema.default({ extraAllergens: [] }),
  /** A one-off browsing preference can be replaced by a different search, unlike a declared diet. */
  browsingDiet: z.boolean().default(false),
  /** Grounding facts: every dish/restaurant the agent has actually been shown by a tool. */
  seenDishes: z.record(z.string(), z.object({ name: z.string(), restaurantId: z.string(), priceInr: z.number() })).default({}),
  seenRestaurants: z.record(z.string(), z.string()).default({}),
  focusDishIds: z.array(z.string()).default([]),
  /** Dishes the user has actually seen, oldest first. */
  shown: z.array(z.string()).default([]),
  pending: PendingSchema.nullable().default(null),
  /** A closest-safe alternative Genie has OFFERED but not added. Only a whole-message "yes" next turn accepts it. */
  offer: z.object({ dishId: z.string(), quantity: z.number().int().min(1).max(25), requested: z.string().nullable() }).nullable().default(null),
  /** Numbered options Genie listed last turn and is waiting on; "the second one" picks from these. */
  choices: z.object({ dishIds: z.array(z.string()).max(5), quantity: z.number().int().min(1).max(25), said: z.string().default(""), /** shown = a browse shortlist, not a list Genie asked the user to number. */ shown: z.boolean().default(false) }).nullable().default(null),
  /** A picked dish waiting for a yes to replace another restaurant's cart. Nothing is removed without it. */
  swap: z.object({ dishId: z.string(), quantity: z.number().int().min(1).max(25), said: z.string(), cartVersion: z.number().optional() }).nullable().default(null),
  lastOrderId: z.string().nullable().default(null),
  /** True until the person says something other than another "yes" after an order: a repeated yes never reorders. */
  justPlaced: z.boolean().default(false),
  turn: z.number().int().default(0),
});
export type GenieState = z.infer<typeof StateSchema>;
export const newState = (): GenieState => StateSchema.parse({});

/** Merge router-extracted constraints. A new explicit value replaces the old; absent fields persist. */
export function mergeConstraints(cur: Constraints, upd: Partial<Constraints>): Constraints {
  const next: Constraints = { ...cur };
  for (const [k, v] of Object.entries(upd)) {
    if (v === undefined || v === null || (Array.isArray(v) && v.length === 0)) continue;
    if (k === "extraAllergens") next.extraAllergens = [...new Set([...cur.extraAllergens, ...(v as string[])])];
    else (next as Record<string, unknown>)[k] = v;
  }
  return next;
}

/** Keep the seen-maps bounded so state stays small. */
export function trimSeen(s: GenieState, max = 150): void {
  const ids = Object.keys(s.seenDishes);
  if (ids.length > max) for (const id of ids.slice(0, ids.length - max)) delete s.seenDishes[id];
}
