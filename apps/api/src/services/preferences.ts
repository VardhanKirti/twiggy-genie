import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { dishes, orderItems, orders, restaurants, userPreferences } from "../db/schema.js";
import type { Ctx } from "../lib/ctx.js";

/**
 * G2 preference memory. Two strictly separate things:
 *  - EXPLICIT preferences the user typed (favourite/avoided cuisines, spice) — stored, editable, deletable.
 *  - INFERRED habits computed on demand from the user's REAL, non-cancelled past orders. Nothing is stored or invented;
 *    with zero orders there is nothing to infer. The user can switch inference off.
 * Neither ever relaxes diet or allergen rules: those live in `profiles` and are enforced by the policy engine alone.
 */
export const PreferencePatch = z.object({
  inference_enabled: z.boolean().optional(),
  favorite_cuisines: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  avoid_cuisines: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  spice_preference: z.number().int().min(0).max(5).nullable().optional(),
}).strict();

async function row(ctx: Ctx, userId: string) {
  const [r] = await ctx.db.select().from(userPreferences).where(eq(userPreferences.userId, userId));
  return r ?? { userId, inferenceEnabled: true, favoriteCuisines: [] as string[], avoidCuisines: [] as string[], spicePreference: null as number | null };
}

export async function getPreferences(ctx: Ctx, userId: string, dishLimit = 5) {
  const p = await row(ctx, userId);
  const base = {
    inference_enabled: p.inferenceEnabled,
    explicit: { favorite_cuisines: p.favoriteCuisines, avoid_cuisines: p.avoidCuisines, spice_preference: p.spicePreference },
    safety_note: "Preferences only rank and suggest. They never change your diet or allergen rules.",
  };
  if (!p.inferenceEnabled) return { ...base, inferred: null };

  const rows = await ctx.db.select({
    orderId: orders.id, total: orders.totalPaise, cuisine: restaurants.cuisine, restaurant: restaurants.name, restaurantId: restaurants.id,
    dishId: orderItems.dishId, dishName: orderItems.name, qty: orderItems.quantity, unit: orderItems.unitPricePaise, spice: dishes.spiceLevel,
  }).from(orders)
    .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
    .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
    .leftJoin(dishes, eq(dishes.id, orderItems.dishId))
    .where(and(eq(orders.userId, userId), ne(orders.status, "CANCELLED")));

  const orderIds = new Set(rows.map((r) => r.orderId));
  if (orderIds.size === 0) return { ...base, inferred: { based_on_orders: 0, top_cuisines: [], usual_dishes: [], typical_spice: null, average_order_inr: null } };

  const cuisines = new Map<string, Set<string>>();
  const dishesMap = new Map<string, { dish_id: string; name: string; restaurant: string; restaurant_id: string; times: number; price_inr: number }>();
  const totals = new Map<string, number>();
  let spiceSum = 0, spiceQty = 0;
  for (const r of rows) {
    (cuisines.get(r.cuisine) ?? cuisines.set(r.cuisine, new Set()).get(r.cuisine)!).add(r.orderId);
    totals.set(r.orderId, r.total);
    const d = dishesMap.get(r.dishId) ?? { dish_id: r.dishId, name: r.dishName, restaurant: r.restaurant, restaurant_id: r.restaurantId, times: 0, price_inr: r.unit / 100 };
    d.times += r.qty; dishesMap.set(r.dishId, d);
    if (r.spice != null) { spiceSum += r.spice * r.qty; spiceQty += r.qty; }
  }
  return {
    ...base,
    inferred: {
      based_on_orders: orderIds.size,
      top_cuisines: [...cuisines.entries()].map(([cuisine, s]) => ({ cuisine, orders: s.size })).sort((a, b) => b.orders - a.orders || a.cuisine.localeCompare(b.cuisine)).slice(0, 3),
      usual_dishes: [...dishesMap.values()].sort((a, b) => b.times - a.times || a.name.localeCompare(b.name)).slice(0, dishLimit),
      typical_spice: spiceQty ? Math.round((spiceSum / spiceQty) * 10) / 10 : null,
      average_order_inr: Math.round([...totals.values()].reduce((a, b) => a + b, 0) / totals.size) / 100,
    },
  };
}

export async function updatePreferences(ctx: Ctx, userId: string, patch: z.infer<typeof PreferencePatch>) {
  const cur = await row(ctx, userId);
  const next = {
    userId,
    inferenceEnabled: patch.inference_enabled ?? cur.inferenceEnabled,
    favoriteCuisines: patch.favorite_cuisines ?? cur.favoriteCuisines,
    avoidCuisines: patch.avoid_cuisines ?? cur.avoidCuisines,
    spicePreference: patch.spice_preference === undefined ? cur.spicePreference : patch.spice_preference,
    updatedAt: ctx.now(),
  };
  await ctx.db.insert(userPreferences).values(next).onConflictDoUpdate({ target: userPreferences.userId, set: next });
  return getPreferences(ctx, userId);
}

export async function resetPreferences(ctx: Ctx, userId: string) {
  await ctx.db.delete(userPreferences).where(eq(userPreferences.userId, userId));
  return getPreferences(ctx, userId);
}
