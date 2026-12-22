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

export async function signup(ctx: Ctx, input: z.infer<typeof SignupInput>): Promise<string> {
  const exists = await ctx.db.select({ id: users.id }).from(users).where(eq(users.email, input.email)).limit(1);
  if (exists.length) throw new AppError("CONFLICT", "An account with this email already exists.", {}, 409);
  return createUserWithProfile(ctx, {
    email: input.email, name: input.name, passwordHash: await hashPassword(input.password), isEval: false, profile: input.profile,
  });
}

export async function login(ctx: Ctx, email: string, password: string): Promise<string> {
  const [u] = await ctx.db.select().from(users).where(eq(users.email, email.trim().toLowerCase())).limit(1);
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
/** Identity is ONLY ever derived from here — never from a tool argument or request field. */
export async function userFromBearer(ctx: Ctx, token: string): Promise<string | null> {
  const [t] = await ctx.db.select({ userId: apiTokens.userId }).from(apiTokens)
    .where(and(eq(apiTokens.tokenHash, sha256(token)), gt(apiTokens.expiresAt, ctx.now()), isNull(apiTokens.revokedAt))).limit(1);
  return t?.userId ?? null;
}

export const EvalTokenInput = z.object({
  diet: DietSchema,
  allergens: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  city: z.enum(CITIES),
  budget: z.number().positive().max(1_000_000).optional(),
}).strict();

/** POST /api/eval/token — fresh isolated user per call. */
export async function createEvalUser(ctx: Ctx, input: z.infer<typeof EvalTokenInput>): Promise<string> {
  const handle = randomToken(9).toLowerCase().replace(/[^a-z0-9]/g, "x");
  const userId = await createUserWithProfile(ctx, {
    email: `eval-${handle}@eval.twiggy.invalid`, name: "Eval User", passwordHash: null, isEval: true,
    profile: { diet: input.diet, allergens: input.allergens, city: input.city, ...(input.budget ? { default_budget: input.budget } : {}) },
  });
  return issueToken(ctx, userId, "eval");
}
