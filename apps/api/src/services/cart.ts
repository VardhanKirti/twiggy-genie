import { eq, inArray, and, isNull, ne } from "drizzle-orm";
import { estimateEta, evaluateCart, stricterDiet, type Diet, type RequestConstraints, type CartLineInput, type Violation } from "@twiggy/core";
import type { Db } from "../db/client.js";
import { cartItems, carts, confirmations, dishes, groupItems, groupOrders, restaurants } from "../db/schema.js";
import type { Ctx } from "../lib/ctx.js";
import { AppError, type ErrorCode } from "../lib/errors.js";
import { canonicalJson, newId } from "../lib/ids.js";
import { suggestAlternatives, toPolicyDish, toPolicyRestaurant, type DishRow, type RestaurantRow } from "./catalog.js";
import { constraintsFor, lockedProfile, getProfile } from "./profile.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type CartOp =
  | { kind: "switch"; dishId: string; qty: number; expectedVersion: number }
  | { kind: "add"; dishId: string; qty: number }
  | { kind: "set"; dishId: string; qty: number }
  | { kind: "remove"; dishId: string }
  | { kind: "replace"; oldDishId: string; newDishId: string }
  | { kind: "clear"; resetLimits?: boolean };

const PRIORITY: ErrorCode[] = [
  "ALLERGEN_VIOLATION", "DIET_VIOLATION", "METADATA_INVALID", "RESTAURANT_CLOSED", "CITY_MISMATCH",
  "BUDGET_EXCEEDED", "ETA_EXCEEDED", "MULTI_RESTAURANT_CART", "INVALID_QUANTITY", "DISH_RESTAURANT_MISMATCH", "EMPTY_CART",
];
export function violationsToError(vs: Violation[]): AppError {
  const code = PRIORITY.find((c) => vs.some((v) => v.code === c)) ?? "POLICY_VIOLATION";
  const first = vs.find((v) => v.code === code)!;
  return new AppError(code, first.message, { violations: vs });
}

export async function ensureCart(tx: Tx, userId: string): Promise<typeof carts.$inferSelect> {
  // Almost every call finds the cart, so it is locked in one trip; only a first visit pays for creating it.
  const locked = () => tx.select().from(carts).where(eq(carts.userId, userId)).for("update");
  const [existing] = await locked();
  if (existing) return existing;
  await tx.insert(carts).values({ id: newId("cart"), userId }).onConflictDoNothing({ target: carts.userId });
  const [c] = await locked();
  return c!;
}

export interface LoadedLine { dish: DishRow; restaurant: RestaurantRow; quantity: number }

export async function loadLines(tx: Tx | Db, cartId: string): Promise<LoadedLine[]> {
  // One trip for lines, dishes and restaurants: each extra trip to a distant database is visible to the person waiting.
  const rows = await tx.select({ dish: dishes, restaurant: restaurants, quantity: cartItems.quantity }).from(cartItems)
    .innerJoin(dishes, eq(dishes.id, cartItems.dishId)).innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
    .where(eq(cartItems.cartId, cartId));
  return rows.sort((a, b) => a.dish.id.localeCompare(b.dish.id));
}

export const toPolicyLines = (ls: LoadedLine[]): CartLineInput[] =>
  ls.map((l) => ({ dish: toPolicyDish(l.dish), restaurant: toPolicyRestaurant(l.restaurant), quantity: l.quantity }));

/** The kitchen overhead depends on all distinct dishes, so a search ETA alone cannot authorize checkout. */
export function cartEta(lines: LoadedLine[], profile: { lat: number; lng: number }, maxMinutes?: number) {
  const eta = lines.length ? estimateEta(lines.map(l => l.dish.prepMinutes), lines[0]!.restaurant, profile) : null;
  const violation: Violation | undefined = maxMinutes !== undefined && lines.length && (!eta || eta.minutes > maxMinutes)
    ? { code: "ETA_EXCEEDED", message: eta ? `The whole cart takes about ${eta.minutes} minutes, above your ${maxMinutes}-minute limit.` : "Cannot verify the requested delivery time." }
    : undefined;
  return { eta, violation };
}

export async function viewCart(db: Db | Tx, userId: string) {
  const readProfile = () => getProfile(db as Db, userId), readCart = () => db.select().from(carts).where(eq(carts.userId, userId)).limit(1);
  // Together when each can have its own connection; a transaction has only one, so there they take turns.
  const [profile, [cart]] = "rollback" in db ? [await readProfile(), await readCart()] : await Promise.all([readProfile(), readCart()]);
  const lines = cart ? await loadLines(db, cart.id) : [];
  const safety = cartLimits(cart?.requestSafety ?? {});
  const cons = constraintsFor(profile, { ...safety, maxTotalPaise: cart?.maxTotalPaise ?? undefined });
  const ev = evaluateCart(cons, toPolicyLines(lines));
  const { eta, violation } = cartEta(lines, profile, safety.maxEtaMinutes);
  if (violation) ev.violations.push(violation);
  return {
    cart_id: cart?.id ?? null,
    version: cart?.version ?? 0,
    restaurant: lines.length ? { restaurant_id: lines[0]!.restaurant.id, name: lines[0]!.restaurant.name } : null,
    items: lines.map((l) => ({
      dish_id: l.dish.id, name: l.dish.name, quantity: l.quantity, unit_price_inr: l.dish.pricePaise / 100,
      line_total_inr: (l.dish.pricePaise * l.quantity) / 100, veg_type: l.dish.vegType, rating: l.dish.rating, spice_level: l.dish.spiceLevel, allergens: l.dish.allergens,
    })),
    total_inr: ev.totalPaise / 100,
    total_paise: ev.totalPaise,
    request_budget_inr: cart?.maxTotalPaise ? cart.maxTotalPaise / 100 : null,
    // Limits stated for this order (by an assistant or Genie), so the person can see them and clear them.
    request_limits: {
      max_price_inr: safety.maxPricePaise == null ? null : safety.maxPricePaise / 100,
      max_eta_minutes: safety.maxEtaMinutes ?? null,
      diet: safety.diet && stricterDiet(profile.diet as Diet, safety.diet) !== profile.diet ? safety.diet : null,
      exclude_allergens: [...(safety.extraAllergens ?? [])],
    },
    eta,
    issues: ev.violations,
    requires_acknowledgement: ev.requiredAcks,
    delivery_city: profile.city,
  };
}

/** Search diet, price and ETA are provisional. The next search replaces them, while real cart limits survive. */
export async function rememberSearch(ctx: Ctx, userId: string, opts: CartRequest, hasResults: boolean, ingredients: string[] = []) {
  await ctx.db.transaction(async tx => {
    const hasLimits = opts.maxPricePaise !== undefined || opts.maxEtaMinutes !== undefined ||
      opts.maxTotalPaise !== undefined || opts.diet || opts.extraAllergens?.length || ingredients.length;
    if (!hasLimits) {
      const [row] = await tx.select({ safety: carts.requestSafety }).from(carts).where(eq(carts.userId, userId));
      if (!row?.safety.search) return;
    }
    const cart = await ensureCart(tx, userId);
    // The most recent search constrains a direct add, even if it found nothing. A new search supersedes it.
    const search = opts.maxPricePaise !== undefined || opts.maxEtaMinutes !== undefined || opts.diet || ingredients.length
      ? { diet: opts.diet, maxPricePaise: opts.maxPricePaise, maxEtaMinutes: opts.maxEtaMinutes, ...(ingredients.length ? { extraAllergens: ingredients } : {}) }
      : undefined;
    const requestSafety = tightenRequest(cart.requestSafety, {
      extraAllergens: opts.extraAllergens,
      maxPricePaise: hasResults && opts.replaceMaxPrice ? opts.maxPricePaise : undefined,
      maxEtaMinutes: hasResults && opts.replaceMaxEta ? opts.maxEtaMinutes : undefined,
      replaceMaxPrice: opts.replaceMaxPrice, replaceMaxEta: opts.replaceMaxEta,
    });
    const maxTotalPaise = hardCap(cart.maxTotalPaise, opts.maxTotalPaise, opts.replaceMaxTotal);
    await saveLimits(ctx, tx, cart, { ...requestSafety, ...(search ? { search } : {}) }, maxTotalPaise);
  });
}

async function saveLimits(ctx: Ctx, tx: Tx, cart: typeof carts.$inferSelect, requestSafety: typeof cart.requestSafety, maxTotalPaise: number | null) {
  const stored = JSON.parse(JSON.stringify(requestSafety));
  if (maxTotalPaise === cart.maxTotalPaise && canonicalJson(stored) === canonicalJson(cart.requestSafety)) return;
  await tx.update(carts).set({ requestSafety, maxTotalPaise, version: cart.version + 1, updatedAt: ctx.now() }).where(eq(carts.id, cart.id));
  await tx.update(confirmations).set({ supersededAt: ctx.now() })
    .where(and(eq(confirmations.cartId, cart.id), isNull(confirmations.consumedAt), isNull(confirmations.supersededAt)));
}

/** A limit stated in a call that was then refused still stands: the next call must not slip past it by leaving it out. */
export async function rememberRequest(ctx: Ctx, userId: string, opts: CartRequest) {
  await ctx.db.transaction(async (tx) => {
    const cart = await ensureCart(tx, userId);
    // A refused mutation remembers its own stated limits, without turning browsing filters into permanent ones.
    const requestSafety = { ...tightenRequest(cart.requestSafety, opts), ...(cart.requestSafety.search ? { search: cart.requestSafety.search } : {}) };
    const maxTotalPaise = hardCap(cart.maxTotalPaise, opts.maxTotalPaise, opts.replaceMaxTotal);
    await saveLimits(ctx, tx, cart, requestSafety, maxTotalPaise);
  });
}

/** The ONLY way a cart changes. Whole-cart policy runs inside the same transaction; any violation rolls back. */
export function tightenRequest(previous: RequestConstraints, next: CartRequest): RequestConstraints {
  return {
    maxPricePaise: next.maxPricePaise === undefined ? previous.maxPricePaise : next.replaceMaxPrice ? next.maxPricePaise : Math.min(previous.maxPricePaise ?? Infinity, next.maxPricePaise),
    maxEtaMinutes: next.maxEtaMinutes === undefined ? previous.maxEtaMinutes : next.replaceMaxEta ? next.maxEtaMinutes : Math.min(previous.maxEtaMinutes ?? Infinity, next.maxEtaMinutes),
    diet: stricterDiet(previous.diet ?? "nonveg", next.diet ?? "nonveg"),
    extraAllergens: [...new Set([...(previous.extraAllergens ?? []), ...(next.extraAllergens ?? [])])],
  };
}

/** Apply the latest browsing filters only at the point where a cart change or preview is attempted. */
export function cartLimits(request: typeof carts.$inferSelect.requestSafety): RequestConstraints {
  return request.search ? tightenRequest(request, request.search) : request;
}

/** Only explicitly restated numeric limits can be raised. Diet and allergens always accumulate. */
export type CartRequest = RequestConstraints & { replaceMaxTotal?: boolean | undefined; replaceMaxPrice?: boolean | undefined; replaceMaxEta?: boolean | undefined };

export function hardCap(existing: number | null, requested?: number, replace = false) {
  if (replace && requested !== undefined) return requested;
  return existing === null ? requested ?? null : Math.min(existing, requested ?? existing);
}

export async function mutateCart(ctx: Ctx, userId: string, op: CartOp, opts: CartRequest = {}) {
  try {
    await ctx.db.transaction(async (tx) => {
      const profile = await lockedProfile(tx, userId);
      const cart = await ensureCart(tx, userId);
      const current = new Map((await tx.select().from(cartItems).where(eq(cartItems.cartId, cart.id))).map((i) => [i.dishId, i.quantity]));

      const mustExist = async (id: string) => {
        const [d] = await tx.select({ id: dishes.id }).from(dishes).where(eq(dishes.id, id)).limit(1);
        if (!d) throw new AppError("NOT_FOUND", `Dish ${id} does not exist.`, { dish_id: id }, 404);
      };
      const qtyOk = (q: number) => {
        if (!Number.isInteger(q) || q < 1 || q > 25)
          throw new AppError("INVALID_QUANTITY", "Quantity must be an integer between 1 and 25.", { quantity: q });
      };
      switch (op.kind) {
        case "switch": {
          if (cart.version !== op.expectedVersion || !current.size)
            throw new AppError("CONFLICT", "The cart changed. Review it before switching restaurants.", {}, 409);
          await mustExist(op.dishId);
          qtyOk(op.qty);
          current.clear();
          current.set(op.dishId, op.qty);
          break;
        }
        case "add": await mustExist(op.dishId); qtyOk(op.qty); current.set(op.dishId, (current.get(op.dishId) ?? 0) + op.qty); qtyOk(current.get(op.dishId)!); break;
        case "set": await mustExist(op.dishId); qtyOk(op.qty); if (!current.has(op.dishId)) throw new AppError("NOT_FOUND", "That dish is not in the cart.", { dish_id: op.dishId }, 404); current.set(op.dishId, op.qty); break;
        case "remove": if (!current.delete(op.dishId)) throw new AppError("NOT_FOUND", "That dish is not in the cart.", { dish_id: op.dishId }, 404); break;
        case "replace": {
          await mustExist(op.newDishId);
          const q = current.get(op.oldDishId);
          if (q === undefined) throw new AppError("NOT_FOUND", "The dish to replace is not in the cart.", { dish_id: op.oldDishId }, 404);
          current.delete(op.oldDishId); current.set(op.newDishId, (current.get(op.newDishId) ?? 0) + q); qtyOk(current.get(op.newDishId)!); break;
        }
        case "clear": current.clear(); break;
      }

      const cap = hardCap(cart.maxTotalPaise, opts.maxTotalPaise, opts.replaceMaxTotal) ?? undefined;
      const safety = op.kind === "clear" || op.kind === "remove"
        ? cart.requestSafety : tightenRequest(cartLimits(cart.requestSafety), opts);
      if (op.kind !== "remove" && op.kind !== "clear" && current.size) {
        const ds = await tx.select().from(dishes).where(inArray(dishes.id, [...current.keys()]));
        const rs = await tx.select().from(restaurants).where(inArray(restaurants.id, [...new Set(ds.map((d) => d.restaurantId))]));
        const rMap = new Map(rs.map((r) => [r.id, r]));
        const lines = ds.map(d => ({ dish: d, restaurant: rMap.get(d.restaurantId)!, quantity: current.get(d.id)! }));
        const ev = evaluateCart(constraintsFor(profile, { ...safety, maxTotalPaise: cap }), toPolicyLines(lines));
        if (!ev.ok) throw violationsToError(ev.violations);
        const { violation } = cartEta(lines, profile, safety.maxEtaMinutes);
        if (violation) throw violationsToError([violation]);
      }

      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      if (current.size) await tx.insert(cartItems).values([...current].map(([dishId, quantity]) => ({ cartId: cart.id, dishId, quantity })));
      const first = [...current.keys()][0];
      const restaurantId = first ? (await tx.select({ r: dishes.restaurantId }).from(dishes).where(eq(dishes.id, first)).limit(1))[0]!.r : null;
      const resetLimits = op.kind === "clear" && op.resetLimits;
      await tx.update(carts).set({
        restaurantId, version: cart.version + 1, updatedAt: ctx.now(),
        // Emptying or switching carts keeps order limits. Only an explicit web reset or checkout releases them.
        groupId: null, requestSafety: resetLimits ? {} : safety, maxTotalPaise: resetLimits ? null : (cap ?? null),
      }).where(eq(carts.id, cart.id));
      // Changing the cart after "Checkout for everyone" backs out of it. If friends have dishes in it, the shared cart opens again
      // instead of vanishing and leaving them stuck.
      if (cart.groupId && (await tx.select({ d: groupItems.dishId }).from(groupItems).where(and(eq(groupItems.groupId, cart.groupId), ne(groupItems.userId, userId))).limit(1)).length)
        await tx.update(groupOrders).set({ status: "open" }).where(and(eq(groupOrders.id, cart.groupId), eq(groupOrders.status, "checkout")));
      // Any cart change invalidates outstanding confirmations.
      await tx.update(confirmations).set({ supersededAt: ctx.now() })
        .where(and(eq(confirmations.cartId, cart.id), isNull(confirmations.consumedAt), isNull(confirmations.supersededAt)));
    });
  } catch (e) {
    // Alternatives are computed AFTER rollback (never inside the transaction).
    if (e instanceof AppError && (op.kind === "add" || op.kind === "replace") && ["ALLERGEN_VIOLATION", "DIET_VIOLATION", "METADATA_INVALID", "RESTAURANT_CLOSED", "BUDGET_EXCEEDED"].includes(e.code)) {
      const target = op.kind === "add" ? op.dishId : op.newDishId;
      const [cart] = await ctx.db.select().from(carts).where(eq(carts.userId, userId));
      const request = tightenRequest(cartLimits(cart?.requestSafety ?? {}), opts);
      // Only suggest what would actually go in: the same restaurant as what stays in the cart, at a price the budget still covers.
      const oldId = op.kind === "replace" ? op.oldDishId : null;
      const lines = cart ? await loadLines(ctx.db, cart.id) : [];
      const kept = lines.filter((l) => l.dish.id !== oldId);
      const qty = op.kind === "add" ? Math.max(1, op.qty) : lines.find((l) => l.dish.id === oldId)?.quantity ?? 1;
      const cap = hardCap(cart?.maxTotalPaise ?? null, opts.maxTotalPaise, opts.replaceMaxTotal);
      const spent = kept.reduce((n, l) => n + l.dish.pricePaise * l.quantity, 0);
      throw new AppError(e.code, e.message, { ...e.details, rejected_dish_id: target, safe_alternatives: await suggestAlternatives(ctx.db, userId, target, 3, request, {
        ...(cap === null ? {} : { maxPricePaise: Math.floor((cap - spent) / qty) }), ...(kept[0] ? { restaurantId: kept[0].restaurant.id } : {}),
      }) });
    }
    throw e;
  }
  return viewCart(ctx.db, userId);
}
