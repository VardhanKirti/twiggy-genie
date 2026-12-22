import { eq } from "drizzle-orm";
import { createDb, type DbHandle } from "../src/db/client.js";
import { seed } from "../src/db/seed.js";
import { dishes, restaurants } from "../src/db/schema.js";
import { createEvalUser, userFromBearer } from "../src/services/auth.js";
import { systemCtx, type Ctx } from "../src/lib/ctx.js";

export interface Harness { h: DbHandle; ctx: Ctx; clock: { t: number }; advance: (sec: number) => void }

let shared: Promise<DbHandle> | null = null;
/** One seeded in-memory Postgres per test file. */
export async function harness(): Promise<Harness> {
  const h = await (shared ??= createDb({ url: process.env.TEST_DATABASE_URL }).then(async (x) => { await seed(x.db); return x; }));
  const clock = { t: Date.parse("2026-01-01T12:00:00Z") };
  const ctx = systemCtx(h.db, { now: () => new Date(clock.t), simSpeed: 1 });
  return { h, ctx, clock, advance: (s) => { clock.t += s * 1000; } };
}

export async function evalUser(ctx: Ctx, p: { diet: "veg" | "jain" | "eggetarian" | "nonveg"; allergens?: string[]; city: "Bengaluru" | "Mumbai" | "Delhi" | "Hyderabad" | "Chennai" | "Pune"; budget?: number }) {
  const token = await createEvalUser(ctx, { diet: p.diet, allergens: p.allergens ?? [], city: p.city, ...(p.budget ? { budget: p.budget } : {}) });
  const userId = (await userFromBearer(ctx, token))!;
  return { token, userId };
}

export async function findDish(ctx: Ctx, pred: (d: typeof dishes.$inferSelect, r: typeof restaurants.$inferSelect) => boolean, city: string) {
  const rs = await ctx.db.select().from(restaurants).where(eq(restaurants.city, city));
  const rm = new Map(rs.map((r) => [r.id, r]));
  const d = (await ctx.db.select().from(dishes)).find((x) => rm.has(x.restaurantId) && pred(x, rm.get(x.restaurantId)!));
  if (!d) throw new Error("no dish matches test predicate");
  return d;
}
