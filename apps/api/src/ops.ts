import { DietSchema, type Diet } from "@twiggy/core";
import { z } from "zod";
import type { Ctx } from "./lib/ctx.js";
import { AppError } from "./lib/errors.js";
import { mutateCart, viewCart } from "./services/cart.js";
import { mutateShared } from "./services/groups.js";
import { getMenu, searchRestaurants } from "./services/catalog.js";
import { placeOrder, previewOrder } from "./services/checkout.js";
import { cancelOrder, getOrder, listOrders } from "./services/orders.js";
import { getProfile, publicProfile } from "./services/profile.js";
import { getPreferences } from "./services/preferences.js";
import { dishes } from "./db/schema.js";
import { eq } from "drizzle-orm";
import { desc } from "drizzle-orm";
import { orders } from "./db/schema.js";

/**
 * SINGLE source of truth for every capability. MCP tools, the web UI's REST layer and Genie all
 * execute these exact handlers — there is no privileged internal path around policy or confirmation.
 * `userId` comes from authenticated server context ONLY; no operation accepts a user id argument.
 */
const numericReplacements = {
  replace_max_price: z.boolean().optional().describe("Only when the user explicitly changes the price per dish. Supply the new max_price_inr."),
  replace_max_eta: z.boolean().optional().describe("Only when the user explicitly changes the delivery window. Supply the new max_eta_minutes."),
};
const safetyInputs = { ...numericReplacements, diet: DietSchema.optional(), exclude_allergens: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  max_price_inr: z.number().positive().multipleOf(0.01).optional().describe("Price ceiling for each dish, independent of the whole-cart budget."),
  max_eta_minutes: z.number().positive().optional().describe("Maximum simulated delivery time for the entire cart. Keep the user's limit on subsequent calls."),
  replace_max_total: z.boolean().optional().describe("true ONLY when the user just stated a new budget for this order: max_total_inr then replaces the earlier cap instead of only lowering it."),
};
type SafetyInput = { replace_max_price?: boolean; replace_max_eta?: boolean; max_total_inr?: number; max_price_inr?: number; diet?: Diet; exclude_allergens?: string[]; replace_max_total?: boolean; max_eta_minutes?: number };
export const safetyOptions = (args: SafetyInput) => ({ maxTotalPaise: rupees(args.max_total_inr), maxPricePaise: rupees(args.max_price_inr), diet: args.diet, extraAllergens: args.exclude_allergens, replaceMaxTotal: args.replace_max_total,
  replaceMaxPrice: args.replace_max_price ?? (args.replace_max_total && args.max_total_inr === undefined),
  replaceMaxEta: args.replace_max_eta ?? (args.replace_max_total && args.max_total_inr === undefined),
  maxEtaMinutes: args.max_eta_minutes });

export interface Op {
  name: string;
  title: string;
  description: string;
  kind: "read" | "write" | "destructive";
  idempotent: boolean;
  input: z.ZodRawShape;
  output: z.ZodType;
  run: (ctx: Ctx, userId: string, args: never) => Promise<unknown>;
}

const inr = z.number().describe("Amount in Indian rupees (₹).");
const Eta = z.object({ minutes: z.number(), prepMinutes: z.number(), travelMinutes: z.number(), distanceKm: z.number(), simulated: z.literal(true) }).nullable();
const DishOut = z.object({
  dish_id: z.string(), name: z.string(), price_inr: inr, veg_type: z.enum(["veg", "egg", "nonveg"]), jain_friendly: z.boolean(),
  spice_level: z.number(), allergens: z.array(z.string()), prep_minutes: z.number(), rating: z.number(), eta_minutes: z.number().nullable(),
});
const CartItemOut = z.object({ rating: z.number().optional(),
  dish_id: z.string(), name: z.string(), quantity: z.number(), unit_price_inr: inr, line_total_inr: inr,
  veg_type: z.string(), spice_level: z.number(), allergens: z.array(z.string()),
});
const CartOut = z.object({
  cart_id: z.string().nullable(), version: z.number(), restaurant: z.object({ restaurant_id: z.string(), name: z.string() }).nullable(),
  items: z.array(CartItemOut), total_inr: inr, total_paise: z.number(), request_budget_inr: inr.nullable(), request_limits: z.object({ diet: z.string().nullable(), exclude_allergens: z.array(z.string()), max_eta_minutes: z.number().nullable(), max_price_inr: inr.nullable() }).optional(), eta: Eta,
  issues: z.array(z.object({ code: z.string(), message: z.string(), dishId: z.string().optional() })),
  requires_acknowledgement: z.array(z.string()), delivery_city: z.string(),
});
const TimelineOut = z.array(z.object({ seq: z.number(), status: z.string(), at: z.string() }));
const OrderOut = z.object({
  order_id: z.string(), status: z.enum(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]),
  restaurant: z.object({ restaurant_id: z.string(), name: z.string() }),
  items: z.array(z.object({ dish_id: z.string(), name: z.string(), quantity: z.number(), unit_price_inr: inr })),
  total_inr: inr, total_paise: z.number(), delivery: z.object({ address: z.string(), city: z.string() }),
  placed_at: z.string(), eta_minutes: z.number(), minutes_remaining: z.number(), cancellable: z.boolean(), timeline: TimelineOut,
  simulated: z.object({ delivery: z.boolean(), payment: z.boolean(), note: z.string() }),
});

const rupees = (v: number | undefined) => (v === undefined ? undefined : Math.round(v * 100));
const qtyAlias = z.number().int().optional();

const defs = [
  {
    name: "search_restaurants", title: "Search restaurants and dishes", kind: "read", idempotent: true,
    description: "MCP searches remember allergies and total budgets. Diet, price and ETA filters apply to the next cart operation and are replaced by a new search. Use replace_max_price or replace_max_eta only for a new user-stated limit. Find restaurants and dishes in the user's delivery city. Results are ALREADY filtered by the user's diet and allergens (never ranked if unsafe). Filters: text query (dish/restaurant/cuisine), cuisine, max price (₹ per dish), min rating, max delivery ETA (minutes, simulated), spice range, extra allergens to avoid. Set `sort_by` for cheapest, fastest or top_rated. `filtered_out` counts what was removed and why, so you can explain an empty result honestly. When nothing fits, `closest_options` gives the smallest single change that would (never to diet or allergies): offer it to the user, do not apply it yourself. Example: {\"query\":\"paneer\",\"max_price\":300,\"min_spice\":3,\"max_eta_minutes\":30}.",
    input: {
      ...numericReplacements, max_total_inr: z.number().positive().multipleOf(0.01).optional(),
      request_text: z.string().max(1500).optional(), query: z.string().max(100).optional(), cuisine: z.string().max(40).optional(), restaurant_id: z.string().regex(/^R\d{3}$/).optional(),
      max_price: z.number().positive().multipleOf(0.01).optional().describe("Max price per dish in ₹"), max_price_inr: safetyInputs.max_price_inr,
      replace_max_total: z.boolean().optional().describe("Search with a newly stated total budget. Supply max_total_inr."),
      min_rating: z.number().min(0).max(5).optional(), max_eta_minutes: z.number().positive().optional(),
      min_spice: z.number().int().min(0).max(5).optional(), max_spice: z.number().int().min(0).max(5).optional(),
      diet: DietSchema.optional(), veg: z.boolean().optional().describe("true = vegetarian only (can only tighten the profile)"),
      exclude_allergens: z.array(z.string().max(40)).max(10).optional(),
      city: z.string().optional().describe("Ignored unless it differs from the delivery city, in which case a note is returned."),
      limit: z.number().int().min(1).max(20).optional(),
      sort_by: z.enum(["best", "cheapest", "fastest", "top_rated"]).optional().describe("Result order. Use \"cheapest\" for the lowest price, \"fastest\" for the shortest ETA."),
    },
    output: z.object({
      order_limits: z.object({ ...safetyInputs, max_total_inr: z.number().positive().optional() }).optional(),
      city: z.string(), named_dishes: z.array(z.string()).optional(), applied_constraints: z.object({ diet: z.string(), allergens: z.array(z.string()), unrecognised_allergens: z.array(z.string()), fish: z.string().optional() }),
      sorted_by: z.string().optional(), note: z.string().optional(),
      closest_options: z.array(z.object({ change: z.string(), restaurant_id: z.string(), restaurant: z.string(), dish: DishOut })).optional(), eligible_dish_count: z.number(), filtered_out: z.record(z.string(), z.number()),
      results: z.array(z.object({
        restaurant_id: z.string(), name: z.string(), cuisine: z.string(), rating: z.number(), price_band: z.number(), is_open: z.boolean(),
        distance_km: z.number(), dishes: z.array(DishOut),
      })), eta_is_simulated: z.literal(true), city_note: z.string().optional(),
    }),
    run: async (ctx: Ctx, uid: string, a: SafetyInput & { request_text?: string; query?: string; cuisine?: string; restaurant_id?: string; max_price?: number; max_price_inr?: number; min_rating?: number; max_eta_minutes?: number; min_spice?: number; max_spice?: number; sort_by?: "best" | "cheapest" | "fastest" | "top_rated"; veg?: boolean; diet?: Diet; exclude_allergens?: string[]; city?: string; limit?: number }) => {
      const r = await searchRestaurants(ctx.db, uid, {
        max_total_inr: a.max_total_inr, replace_max_price: a.replace_max_price, replace_max_eta: a.replace_max_eta,
        request_text: a.request_text, query: a.query, cuisine: a.cuisine, restaurant_id: a.restaurant_id, max_price_inr: a.max_price ?? a.max_price_inr, replace_max_total: a.replace_max_total,
        min_rating: a.min_rating, max_eta_minutes: a.max_eta_minutes, min_spice: a.min_spice, max_spice: a.max_spice,
        exclude_allergens: a.exclude_allergens, diet: a.veg && a.diet !== "jain" ? "veg" : a.diet, limit: a.limit, sort_by: a.sort_by,
      });
      const note = a.city && a.city.toLowerCase() !== r.city.toLowerCase() ? { city_note: `Ignored city "${a.city}": the user delivers to ${r.city}.` } : {};
      return { ...r, ...note };
    },
  },
  {
    name: "get_menu", title: "Get a restaurant's authoritative menu", kind: "read", idempotent: true,
    description: "Full menu of one restaurant (e.g. R001) with live prices. Each dish has `orderable` and `blocked_by` computed for THIS user (diet, allergens, closed restaurant, wrong city). Only add dishes where orderable=true. Dish names repeat within a restaurant, so always refer to dishes by dish_id.",
    input: { restaurant_id: z.string().regex(/^R\d{3}$/, "like R001") },
    output: z.object({
      restaurant: z.object({ restaurant_id: z.string(), name: z.string(), cuisine: z.string(), city: z.string(), rating: z.number(), price_band: z.number(), is_open: z.boolean(), open_hours: z.string() }),
      menu: z.array(DishOut.extend({ orderable: z.boolean(), blocked_by: z.array(z.string()) })), eta_is_simulated: z.literal(true),
    }),
    run: (ctx: Ctx, uid: string, a: { restaurant_id: string }) => getMenu(ctx.db, uid, a.restaurant_id),
  },
  {
    name: "add_to_cart", title: "Add a dish to the cart", kind: "write", idempotent: false,
    description: "Add `quantity` (1–25, default 1) of a dish by dish_id (e.g. D0001) to the user's cart. Server-side policy rejects dishes violating the user's diet/allergens, closed restaurants, other-restaurant mixes, and totals above an explicit `max_total_inr`. A rejection leaves the cart unchanged and may include `safe_alternatives`. Pass `max_total_inr` whenever the user states a budget for this order.",
    input: {
      ...safetyInputs, dish_id: z.string().regex(/^D\d{4}$/, "like D0001"), quantity: z.number().int().optional(), qty: qtyAlias,
      restaurant_id: z.string().regex(/^R\d{3}$/).optional(), max_total_inr: z.number().positive().multipleOf(0.01).optional().describe("Hard cap for the whole cart, ₹"),
    },
    output: CartOut,
    run: async (ctx: Ctx, uid: string, a: SafetyInput & { dish_id: string; quantity?: number; qty?: number; restaurant_id?: string; max_total_inr?: number }) => {
      if (a.restaurant_id) {
        const [d] = await ctx.db.select({ r: dishes.restaurantId }).from(dishes).where(eq(dishes.id, a.dish_id)).limit(1);
        if (d && d.r !== a.restaurant_id) throw new AppError("DISH_RESTAURANT_MISMATCH", `Dish ${a.dish_id} does not belong to ${a.restaurant_id}.`);
      }
      const cap = rupees(a.max_total_inr);
      return mutateShared(ctx, uid, { kind: "add", dishId: a.dish_id, qty: a.quantity ?? a.qty ?? 1 }, { ...safetyOptions(a), maxTotalPaise: cap });
    },
  },
  {
    name: "update_cart_item", title: "Set a cart line's quantity", kind: "write", idempotent: true,
    description: "Set the quantity (1–25) of a dish already in the cart (\"make it two\"). Re-checks all policy. Use remove_from_cart to delete a line.",
    input: { ...safetyInputs, max_total_inr: z.number().positive().multipleOf(0.01).optional(), dish_id: z.string().regex(/^D\d{4}$/), quantity: z.number().int() },
    output: CartOut,
    run: (ctx: Ctx, uid: string, a: SafetyInput & { dish_id: string; quantity: number }) => mutateShared(ctx, uid, { kind: "set", dishId: a.dish_id, qty: a.quantity }, safetyOptions(a)),
  },
  {
    name: "remove_from_cart", title: "Remove a dish from the cart", kind: "write", idempotent: false,
    description: "Remove a dish line from the cart.",
    input: { dish_id: z.string().regex(/^D\d{4}$/) }, output: CartOut,
    run: (ctx: Ctx, uid: string, a: { dish_id: string }) => mutateShared(ctx, uid, { kind: "remove", dishId: a.dish_id }),
  },
  {
    name: "replace_cart_item", title: "Swap one cart dish for another", kind: "write", idempotent: false,
    description: "Replace a dish in the cart with another (quantity carried over), e.g. swap for something less spicy. Only call after the user chose the replacement.",
    input: { ...safetyInputs, max_total_inr: z.number().positive().multipleOf(0.01).optional(), old_dish_id: z.string().regex(/^D\d{4}$/), new_dish_id: z.string().regex(/^D\d{4}$/) }, output: CartOut,
    run: (ctx: Ctx, uid: string, a: SafetyInput & { old_dish_id: string; new_dish_id: string }) => mutateShared(ctx, uid, { kind: "replace", oldDishId: a.old_dish_id, newDishId: a.new_dish_id }, safetyOptions(a)),
  },
  {
    name: "switch_restaurant", title: "Replace the cart with a dish from another restaurant", kind: "destructive", idempotent: false,
    description: "Only after the user agrees to replace the entire cart. Use the version from view_cart as expected_version. A failed check leaves the old cart intact.",
    input: { ...safetyInputs, max_total_inr: z.number().positive().multipleOf(0.01).optional(), expected_version: z.number().int().positive(), dish_id: z.string().regex(/^D\d{4}$/), quantity: z.number().int().min(1).max(25) },
    output: CartOut,
    run: (ctx: Ctx, uid: string, a: SafetyInput & { expected_version: number; dish_id: string; quantity: number }) =>
      mutateShared(ctx, uid, { kind: "switch", expectedVersion: a.expected_version, dishId: a.dish_id, qty: a.quantity }, safetyOptions(a)),
  },
  {
    name: "clear_cart", title: "Empty the cart", kind: "destructive", idempotent: true,
    description: "Remove every item from the cart while keeping all order limits. Ask the user first.", input: {}, output: CartOut,
    run: (ctx: Ctx, uid: string) => mutateCart(ctx, uid, { kind: "clear" }),
  },
  {
    name: "view_cart", title: "View the authoritative cart", kind: "read", idempotent: true,
    description: "Current cart with live prices, total, ETA and any policy issues. Always the source of truth; never quote prices from memory.",
    input: {}, output: CartOut, run: (ctx: Ctx, uid: string) => viewCart(ctx.db, uid),
  },
  {
    name: "preview_order", title: "Validate the cart and get a confirmation id", kind: "write", idempotent: false,
    description: "Validates the whole cart against the user's diet, allergens, budget and restaurant availability, and returns the order summary + a single-use `confirmation_id` valid ~5 minutes. SHOW THE SUMMARY TO THE USER and obtain their explicit approval of it before calling place_order. Pass `max_total_inr` and `exclude_allergens` here too if the user stated them. A new preview invalidates earlier ones; any cart/price/profile change invalidates this one. `requires_acknowledgement` lists extra consents needed (orders above ₹2,000; over the default budget).",
    input: { ...safetyInputs, max_total_inr: z.number().positive().multipleOf(0.01).optional() },
    output: z.object({
      confirmation_id: z.string(), expires_at: z.string(), expires_in_seconds: z.number(), cart_version: z.number(),
      restaurant: z.object({ restaurant_id: z.string(), name: z.string() }), items: z.array(CartItemOut), total_inr: inr, total_paise: z.number(),
      eta: Eta, delivery: z.object({ address: z.string(), city: z.string() }),
      safety_receipt: z.object({
        diet: z.object({ required: DietSchema, pass: z.literal(true) }),
        allergens: z.object({ avoiding: z.array(z.string()), unrecognised: z.array(z.string()), note: z.string().optional(), pass: z.literal(true) }),
        restaurant_open: z.object({ pass: z.literal(true) }),
        price_verified: z.object({ pass: z.literal(true), source: z.string() }),
        budget: z.object({ per_dish_cap_inr: inr.optional(), request_cap_inr: inr.nullable(), default_budget_inr: inr.nullable(), pass: z.literal(true), default_budget_exceeded: z.boolean() }),
        delivery_time: z.object({ max_minutes: z.number(), estimated_minutes: z.number(), pass: z.literal(true) }).optional(),
        disclaimer: z.string(),
      }), requires_acknowledgement: z.array(z.enum(["high_value", "default_budget"])),
      simulated: z.object({ delivery: z.boolean(), payment: z.boolean(), note: z.string() }), next_step: z.string(),
    }),
    run: (ctx: Ctx, uid: string, a: SafetyInput & { max_total_inr?: number }) => previewOrder(ctx, uid, { ...safetyOptions(a), maxTotalPaise: rupees(a.max_total_inr) }),
  },
  {
    name: "place_order", title: "Place the order using a confirmation id", kind: "write", idempotent: false,
    description: "Places the order. REQUIRES a valid, unexpired, unused `confirmation_id` from preview_order for the CURRENT cart. Must only be called after the human user explicitly approved that exact preview — possession of an id is not consent. If preview listed acknowledgements (high_value for totals above ₹2,000, default_budget), the first call is ALWAYS refused with ACKNOWLEDGEMENT_REQUIRED: ask the user, then call again with the matching acknowledge_* flag only if they explicitly agreed. For test tokens the server requests a confirmation form when supported, otherwise include the approval_code from the refusal. When the assistant was connected by signing in, the flags are not enough: the refusal gives an `approval_url` where the user approves on the website, after which the same call succeeds. Pass an `idempotency_key` to make retries safe. Payment and delivery are simulated.",
    input: {
      confirmation_id: z.string().min(8).max(200), acknowledge_high_value: z.boolean().optional(),
      acknowledge_default_budget: z.boolean().optional(), approval_code: z.string().length(24).optional(), idempotency_key: z.string().min(1).max(100).optional(),
    },
    output: OrderOut,
    run: (ctx: Ctx, uid: string, a: { confirmation_id: string; acknowledge_high_value?: boolean; acknowledge_default_budget?: boolean; approval_code?: string; idempotency_key?: string }) =>
      placeOrder(ctx, uid, { confirmationId: a.confirmation_id, acknowledgeHighValue: a.acknowledge_high_value, acknowledgeDefaultBudget: a.acknowledge_default_budget, approvalCode: a.approval_code, idempotencyKey: a.idempotency_key }),
  },
  {
    name: "track_order", title: "Track an order", kind: "read", idempotent: true,
    description: "Status, timeline and remaining simulated ETA of the user's order. Omit order_id for the most recent order.",
    input: { order_id: z.string().optional() }, output: OrderOut,
    run: async (ctx: Ctx, uid: string, a: { order_id?: string }) => {
      let id = a.order_id;
      if (!id) {
        const [latest] = await ctx.db.select({ id: orders.id }).from(orders).where(eq(orders.userId, uid)).orderBy(desc(orders.placedAt)).limit(1);
        if (!latest) throw new AppError("NOT_FOUND", "You have no orders yet.", {}, 404);
        id = latest.id;
      }
      return getOrder(ctx, uid, id);
    },
  },
  {
    name: "cancel_order", title: "Cancel an order", kind: "destructive", idempotent: true,
    description: "Cancel an order. Allowed only while PLACED or ACCEPTED; once PREPARING the kitchen has started and cancellation is refused. Confirm with the user first.",
    input: { order_id: z.string() }, output: OrderOut.extend({ already_cancelled: z.boolean() }),
    run: (ctx: Ctx, uid: string, a: { order_id: string }) => cancelOrder(ctx, uid, a.order_id),
  },
  {
    name: "list_orders", title: "List recent orders", kind: "read", idempotent: true,
    description: "The user's recent orders, newest first.", input: { limit: z.number().int().min(1).max(20).optional() },
    output: z.object({ orders: z.array(OrderOut) }),
    run: async (ctx: Ctx, uid: string, a: { limit?: number }) => ({ orders: await listOrders(ctx, uid, a.limit ?? 10) }),
  },
  {
    name: "get_profile", title: "Get the user's constraints", kind: "read", idempotent: true,
    description: "The user's persistent safety constraints (diet, allergens, city, default budget). These are enforced server-side and cannot be changed through tools.",
    input: { include_usual_dishes: z.boolean().optional() }, output: z.object({
      usual_dishes: z.array(z.object({ dish_id: z.string(), name: z.string(), restaurant_id: z.string(), restaurant: z.string(), times: z.number() })).optional(),
      past_orders: z.number().optional(), history_enabled: z.boolean().optional(),
      diet: z.string(), allergens: z.array(z.string()), allergens_canonical: z.array(z.string()), unrecognised_allergens: z.array(z.string()),
      city: z.string(), address: z.string(), lat: z.number(), lng: z.number(), default_budget_inr: z.number().nullable(),
    }),
    run: async (ctx: Ctx, uid: string, input: { include_usual_dishes?: boolean }) => {
      const profile = publicProfile(await getProfile(ctx.db, uid));
      if (!input.include_usual_dishes) return profile;
      // Every ordered dish (not just the top five): "my usual from X" must find X's even when another restaurant dominates.
      const memory = await getPreferences(ctx, uid, 100);
      return {
        ...profile, history_enabled: memory.inference_enabled, past_orders: memory.inferred?.based_on_orders ?? 0,
        usual_dishes: memory.inferred?.usual_dishes.map(({ dish_id, name, restaurant_id, restaurant, times }) => ({ dish_id, name, restaurant_id, restaurant, times })) ?? [],
      };
    },
  },
] as const;

// Only the signed-in web UI can explicitly discard temporary limits. Never advertise this to an assistant.
export const resetCartLimits: Op = {
  name: "reset_cart_limits", title: "Remove limits and empty the cart", kind: "destructive", idempotent: true,
  description: "Empty the cart and remove temporary order limits. Profile rules still apply.", input: {}, output: CartOut,
  run: (ctx, uid) => mutateCart(ctx, uid, { kind: "clear", resetLimits: true }),
};

export const OPS = defs as unknown as readonly Op[];
export const MANDATORY_TOOLS = ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"] as const;
export const opByName = (n: string): Op | undefined => OPS.find((o) => o.name === n);
