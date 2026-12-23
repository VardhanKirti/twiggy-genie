import { eq } from "drizzle-orm";
import { mergeConstraints, normalizeAllergens, type EffectiveConstraints, type RequestConstraints } from "@twiggy/core";
import type { Db } from "../db/client.js";
import { profiles } from "../db/schema.js";
import { AppError } from "../lib/errors.js";
import type { Ctx } from "../lib/ctx.js";
import { rupeesToPaise } from "@twiggy/core";
import { resolveAddress, type ProfileInput } from "./auth.js";

export type ProfileRow = typeof profiles.$inferSelect;
const GENERATED = " city centre (default delivery point)";

export async function getProfile(db: Db, userId: string): Promise<ProfileRow> {
  const [p] = await db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  if (!p) throw new AppError("NOT_FOUND", "Profile not found.", {}, 404);
  return p;
}

export async function lockedProfile(db: Db, userId: string): Promise<ProfileRow> {
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId)).for("update");
  if (!profile) throw new AppError("NOT_FOUND", "Profile not found.", {}, 404);
  return profile;
}

export function constraintsFor(p: ProfileRow, req: RequestConstraints = {}): EffectiveConstraints {
  return mergeConstraints(
    { diet: p.diet as never, allergens: p.allergens, city: p.city, defaultBudgetPaise: p.defaultBudgetPaise }, req,
  );
}

export function publicProfile(p: ProfileRow) {
  const n = normalizeAllergens(p.allergens);
  return {
    diet: p.diet, allergens: p.allergens, allergens_canonical: n.canonical, unrecognised_allergens: n.unknown,
    city: p.city, address: p.addressLine, lat: p.lat, lng: p.lng,
    default_budget_inr: p.defaultBudgetPaise == null ? null : p.defaultBudgetPaise / 100,
  };
}

export async function updateProfile(ctx: Ctx, userId: string, patch: { [K in keyof ProfileInput]?: ProfileInput[K] | undefined }): Promise<ProfileRow> {
  return ctx.db.transaction(async (tx) => {
    const cur = await lockedProfile(tx, userId);
    const city = patch.city ?? cur.city;
    const cityChanged = patch.city !== undefined && patch.city !== cur.city;
    // The profile form sends the address back unchanged. An old city's address, or a generated default label, must not follow the user.
    const sent = patch.address_line !== undefined && (patch.address_line.endsWith(GENERATED) || (cityChanged && patch.address_line === cur.addressLine))
      ? undefined : patch.address_line;
    const keep = cityChanged || cur.addressLine.endsWith(GENERATED) ? undefined : cur.addressLine;
    const addr = resolveAddress({
      city: city as never,
      ...(patch.lat !== undefined ? { lat: patch.lat } : cityChanged ? {} : { lat: cur.lat }),
      ...(patch.lng !== undefined ? { lng: patch.lng } : cityChanged ? {} : { lng: cur.lng }),
      ...(sent !== undefined ? { address_line: sent } : keep !== undefined ? { address_line: keep } : {}),
    });
    const [row] = await tx.update(profiles).set({
      diet: patch.diet ?? cur.diet,
      allergens: patch.allergens ? [...new Set(patch.allergens.map((s) => s.trim().toLowerCase()))] : cur.allergens,
      city, addressLine: addr.addressLine, lat: addr.lat, lng: addr.lng,
      defaultBudgetPaise: patch.default_budget === undefined ? cur.defaultBudgetPaise
        : patch.default_budget === null ? null : rupeesToPaise(patch.default_budget),
      updatedAt: ctx.now(),
    }).where(eq(profiles.userId, userId)).returning();
    return row!;
  });
}
