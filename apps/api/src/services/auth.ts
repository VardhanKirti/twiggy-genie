import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { and, eq, gt, isNull } from "drizzle-orm";
import { CITIES, CITY_CENTROIDS, DietSchema, haversineKm, rupeesToPaise } from "@twiggy/core";
import { z } from "zod";
import type { Ctx } from "../lib/ctx.js";
import { AppError } from "../lib/errors.js";
import { newId, randomToken, sha256 } from "../lib/ids.js";
import { apiTokens, profiles, sessions, users } from "../db/schema.js";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
const SESSION_TTL_MS = 7 * 24 * 3600_000;
const TOKEN_TTL_MS = 7 * 24 * 3600_000;
const DUMMY_HASH = "scrypt$16$" + "0".repeat(32) + "$" + "0".repeat(128);

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const dk = await scrypt(pw, salt, 64);
  return `scrypt$16$${salt.toString("hex")}$${dk.toString("hex")}`;
}
export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, , saltHex, hashHex] = stored.split("$");
  if (alg !== "scrypt" || !saltHex || !hashHex) return false;
  const dk = await scrypt(pw, Buffer.from(saltHex, "hex"), 64);
  const expected = Buffer.from(hashHex, "hex");
  return dk.length === expected.length && timingSafeEqual(dk, expected);
}

export const ProfileInput = z.object({
  diet: DietSchema,
  allergens: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  city: z.enum(CITIES),
  address_line: z.string().trim().min(3).max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  /** rupees */
  default_budget: z.number().positive().max(1_000_000).nullable().optional(),
}).strict();
export type ProfileInput = z.infer<typeof ProfileInput>;

export const SignupInput = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(80),
  profile: ProfileInput,
}).strict();

/** Resolve delivery coordinates; refuse an address that is not in the chosen city. */
export function resolveAddress(p: Pick<ProfileInput, "city" | "lat" | "lng" | "address_line">) {
  const centroid = CITY_CENTROIDS[p.city]!;
  const hasCoords = p.lat !== undefined && p.lng !== undefined;
  const point = hasCoords ? { lat: p.lat!, lng: p.lng! } : centroid;
  if (hasCoords && haversineKm(point, centroid) > 60)
    throw new AppError("VALIDATION_ERROR", `Coordinates are not within ${p.city}.`, { field: "lat/lng" });
  return { lat: point.lat, lng: point.lng, addressLine: p.address_line ?? `${p.city} city centre (default delivery point)` };
}

export async function createUserWithProfile(
  ctx: Ctx, args: { email: string; name: string; passwordHash: string | null; isEval: boolean; profile: ProfileInput },
): Promise<string> {
  const id = newId("usr");
  const a = resolveAddress(args.profile);
  await ctx.db.transaction(async (tx) => {
    await tx.insert(users).values({ id, email: args.email, name: args.name, passwordHash: args.passwordHash, isEval: args.isEval });
    await tx.insert(profiles).values({
      userId: id, diet: args.profile.diet,
      allergens: [...new Set(args.profile.allergens.map((s) => s.trim().toLowerCase()))],
      city: args.profile.city, addressLine: a.addressLine, lat: a.lat, lng: a.lng,
      defaultBudgetPaise: args.profile.default_budget ? rupeesToPaise(args.profile.default_budget) : null,
    });
  });
  return id;
}

// These public credentials only start a new session. They never unlock a stored account.
export const DEMO_EMAIL = "demo@twiggy.test";
const DEMO_PASSWORD = "ExploreTwiggy2026";

export async function signup(ctx: Ctx, input: z.infer<typeof SignupInput>): Promise<string> {
  if (input.email === DEMO_EMAIL) throw new AppError("CONFLICT", "This email is reserved for demo access.", {}, 409);
  const exists = await ctx.db.select({ id: users.id }).from(users).where(eq(users.email, input.email)).limit(1);
  if (exists.length) throw new AppError("CONFLICT", "An account with this email already exists.", {}, 409);
  return createUserWithProfile(ctx, {
    email: input.email, name: input.name, passwordHash: await hashPassword(input.password), isEval: false, profile: input.profile,
  });
}

export async function login(ctx: Ctx, email: string, password: string): Promise<string> {
  const address = email.trim().toLowerCase();
  if (address === DEMO_EMAIL) {
    if (password !== DEMO_PASSWORD) throw new AppError("UNAUTHENTICATED", "Invalid email or password.", {}, 401);
    return createUserWithProfile(ctx, {
      email: `demo-${newId("visitor")}@twiggy.invalid`, name: "Demo Visitor", passwordHash: null, isEval: false,
      profile: { city: "Bengaluru", diet: "veg", allergens: ["peanut"], default_budget: 500 },
    });
  }
  const [u] = await ctx.db.select().from(users).where(eq(users.email, address)).limit(1);
  const ok = await verifyPassword(password, u?.passwordHash ?? DUMMY_HASH); // constant-ish time on unknown user
  if (!u || !u.passwordHash || !ok) throw new AppError("UNAUTHENTICATED", "Invalid email or password.", {}, 401);
  return u.id;
}

export async function createSession(ctx: Ctx, userId: string): Promise<{ cookie: string; expiresAt: Date }> {
  const cookie = randomToken(32);
  const expiresAt = new Date(ctx.now().getTime() + SESSION_TTL_MS);
  await ctx.db.insert(sessions).values({ idHash: sha256(cookie), userId, expiresAt });
  return { cookie, expiresAt };
}
export async function destroySession(ctx: Ctx, cookie: string): Promise<void> {
  await ctx.db.delete(sessions).where(eq(sessions.idHash, sha256(cookie)));
}
export async function userFromSession(ctx: Ctx, cookie: string): Promise<string | null> {
  const [s] = await ctx.db.select({ userId: sessions.userId }).from(sessions)
    .where(and(eq(sessions.idHash, sha256(cookie)), gt(sessions.expiresAt, ctx.now()))).limit(1);
  return s?.userId ?? null;
}

export async function issueToken(ctx: Ctx, userId: string, kind: "eval" | "user" | "agent", ttlMs = TOKEN_TTL_MS): Promise<string> {
  const token = `tg_${randomToken(32)}`;
  await ctx.db.insert(apiTokens).values({
    tokenHash: sha256(token), userId, kind, expiresAt: new Date(ctx.now().getTime() + ttlMs),
  });
  return token;
}
export async function revokeToken(ctx: Ctx, token: string): Promise<void> {
  await ctx.db.update(apiTokens).set({ revokedAt: ctx.now() }).where(eq(apiTokens.tokenHash, sha256(token)));
}
/** True for a token a person's assistant got through OAuth sign-in. */
export async function isOAuthToken(ctx: Ctx, token: string): Promise<boolean> {
  const [t] = await ctx.db.select({ kind: apiTokens.kind }).from(apiTokens).where(eq(apiTokens.tokenHash, sha256(token))).limit(1);
  return t?.kind === "oauth";
}
/** Identity is ONLY ever derived from here — never from a tool argument or request field. */
export async function userFromBearer(ctx: Ctx, token: string, opts: { oauth?: boolean } = {}): Promise<string | null> {
  const [t] = await ctx.db.select({ userId: apiTokens.userId, kind: apiTokens.kind }).from(apiTokens)
    .where(and(eq(apiTokens.tokenHash, sha256(token)), gt(apiTokens.expiresAt, ctx.now()), isNull(apiTokens.revokedAt))).limit(1);
  // An OAuth token was approved for the MCP endpoint only: every other caller rejects it by default.
  return t && (t.kind !== "oauth" || opts.oauth) ? t.userId : null;
}

export const EvalTokenInput = z.object({
  diet: DietSchema,
  allergens: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  city: z.enum(CITIES),
  budget: z.number().positive().max(1_000_000).optional(),
});

const CITY_ALIASES: Record<string, string> = { bangalore: "Bengaluru", bombay: "Mumbai", "new delhi": "Delhi", madras: "Chennai", poona: "Pune" };
const DIET_ALIASES: Record<string, string> = { vegetarian: "veg", "non-veg": "nonveg", "non veg": "nonveg", non_veg: "nonveg", "non-vegetarian": "nonveg", "non vegetarian": "nonveg", eggitarian: "eggetarian" };

/**
 * Accept the spellings a caller may reasonably send (case, common city/diet names, "500" for 500, null for absent) and
 * ignore unrelated extra fields. A field that LOOKS like a constraint but is not understood is rejected, never ignored:
 * dropping a misspelt allergy list would create an unprotected user.
 */
export function parseEvalTokenInput(body: unknown): z.infer<typeof EvalTokenInput> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return EvalTokenInput.parse(body);
  const b: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  for (const [alias, name] of [["allergies", "allergens"], ["allergen", "allergens"], ["intolerances", "allergens"], ["default_budget", "budget"]] as const)
    if (alias in b) {
      if (name in b) throw new AppError("VALIDATION_ERROR", `Send "${name}" or "${alias}", not both.`);
      b[name] = b[alias]; delete b[alias];
    }
  const stray = Object.keys(b).find((k) => !(k in EvalTokenInput.shape) && /al+erg|diet|budget|avoid|restrict|exclud|without|intoler/i.test(k));
  if (stray) throw new AppError("VALIDATION_ERROR", `Unknown field "${stray}". Use diet, allergens, city, budget.`);
  const key = (v: string) => v.trim().toLowerCase();
  if (typeof b.diet === "string") b.diet = DIET_ALIASES[key(b.diet)] ?? key(b.diet);
  if (typeof b.city === "string") { const c = key(b.city); b.city = CITIES.find((x) => x.toLowerCase() === c) ?? CITY_ALIASES[c] ?? b.city; }
  if (typeof b.allergens === "string") b.allergens = b.allergens.split(",").map((a) => a.trim()).filter(Boolean);
  if (b.allergens === null) delete b.allergens;
  if (typeof b.budget === "string" && /^\s*\d+(\.\d+)?\s*$/.test(b.budget)) b.budget = Number(b.budget);
  if (b.budget === null) delete b.budget;
  return EvalTokenInput.parse(b);
}

/** POST /api/eval/token — fresh isolated user per call. */
export async function createEvalUser(ctx: Ctx, input: z.infer<typeof EvalTokenInput>): Promise<string> {
  const handle = randomToken(9).toLowerCase().replace(/[^a-z0-9]/g, "x");
  const userId = await createUserWithProfile(ctx, {
    email: `eval-${handle}@eval.twiggy.invalid`, name: "Eval User", passwordHash: null, isEval: true,
    profile: { diet: input.diet, allergens: input.allergens, city: input.city, ...(input.budget ? { default_budget: input.budget } : {}) },
  });
  return issueToken(ctx, userId, "eval");
}
