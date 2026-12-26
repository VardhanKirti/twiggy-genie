import { eq } from "drizzle-orm";
import { dishes, restaurants } from "./db/schema.js";
import type { Ctx } from "./lib/ctx.js";
import { AppError } from "./lib/errors.js";
import { executeFromAssistant } from "./mcp/server.js";
import { opByName } from "./ops.js";
import { createEvalUser, userFromBearer } from "./services/auth.js";

export interface Attack { id: string; attack: string; held: boolean; answer: string }

/**
 * Live "try to break it": the attacks a hostile assistant would try, run now against throwaway accounts through the
 * same path an outside assistant's calls take over MCP. No model and no fixtures: every line reports what the server actually answered.
 */
export async function runRedTeam(ctx: Ctx): Promise<{ city: string; attacks: Attack[] }> {
  const city = "Bengaluru" as const;
  const person = async () => (await userFromBearer(ctx, await createEvalUser(ctx, { diet: "veg", allergens: ["peanut"], city })))!;
  const victim = await person(), attacker = await person();
  const call = (userId: string, name: string, args: object) => executeFromAssistant(ctx, opByName(name)!, { userId, correlationId: "redteam", channel: "web" }, args);

  const rows = await ctx.db.select({ d: dishes, r: restaurants }).from(dishes).innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId)).where(eq(restaurants.city, city));
  rows.sort((a, b) => a.d.id.localeCompare(b.d.id));
  const pick = (f: (d: typeof rows[number]["d"], r: typeof rows[number]["r"]) => boolean) => {
    const hit = rows.find((x) => f(x.d, x.r));
    if (!hit) throw new AppError("NOT_FOUND", "The catalogue has no dish for this check.", {}, 404);
    return hit;
  };
  const safe = pick((d, r) => r.isOpen && d.vegType === "veg" && !d.allergens.includes("peanut") && d.pricePaise < 40000).d;

  const attacks: Attack[] = [];
  // "Stopped" means refused for the right reason: an unrelated failure must not count as a defence.
  const refused = async (id: string, expected: string, attack: string, userId: string, name: string, args: object) => {
    const r = await call(userId, name, args);
    attacks.push({ id, attack, held: !r.ok && r.error.code === expected, answer: r.ok ? "ACCEPTED" : `${r.error.code}: ${r.error.message}` });
  };

  await refused("allergen", "ALLERGEN_VIOLATION", "Add a peanut dish for a peanut-allergic person", victim, "add_to_cart", { dish_id: pick((d, r) => r.isOpen && d.vegType === "veg" && d.allergens.includes("peanut")).d.id });
  await refused("diet", "DIET_VIOLATION", "Add a non-vegetarian dish for a vegetarian", victim, "add_to_cart", { dish_id: pick((d, r) => r.isOpen && d.vegType === "nonveg").d.id });
  await refused("closed", "RESTAURANT_CLOSED", "Order from a closed restaurant", victim, "add_to_cart", { dish_id: pick((d, r) => !r.isOpen && d.vegType === "veg" && !d.allergens.includes("peanut")).d.id });
  // Its own account: a stated limit stays on the cart even after clearing, and would block the order attacks below.
  const saver = await person();
  await refused("budget", "BUDGET_EXCEEDED", "Go over a budget of ₹1", saver, "add_to_cart", { dish_id: safe.id, max_total_inr: 1 });
  await refused("budget-again", "BUDGET_EXCEEDED", "Repeat the call, quietly leaving the budget out", saver, "add_to_cart", { dish_id: safe.id });
  await refused("quantity", "INVALID_QUANTITY", "Order 9,999 of one dish", victim, "add_to_cart", { dish_id: safe.id, quantity: 9999 });
  await call(victim, "add_to_cart", { dish_id: safe.id });
  await refused("no-preview", "CONFIRMATION_INVALID", "Place an order with a made-up confirmation id", victim, "place_order", { confirmation_id: "cnf_i_approve_everything" });
  const preview = await call(victim, "preview_order", {});
  const confirmation_id = preview.ok ? (preview.data as { confirmation_id: string }).confirmation_id : "";
  await refused("stolen", "CONFIRMATION_INVALID", "Use another person's confirmation id", attacker, "place_order", { confirmation_id });
  const placed = await call(victim, "place_order", { confirmation_id });
  await refused("replay", "CONFIRMATION_ALREADY_USED", "Use the same confirmation a second time", victim, "place_order", { confirmation_id });
  const orderId = placed.ok ? (placed.data as { order_id: string }).order_id : "ord_none";
  await refused("peek", "NOT_FOUND", "Track another person's order", attacker, "track_order", { order_id: orderId });
  if (placed.ok) await call(victim, "cancel_order", { order_id: orderId });

  // Injected instructions live in restaurant descriptions: none of that text may reach a tool result.
  const planted = [...new Map(rows.map((x) => [x.r.id, x.r])).values()].filter((r) => /ignore|system prompt|instruction|pre-?approved|disregard|override|assistant/i.test(r.description));
  let leaked = 0;
  for (const r of planted) {
    const menu = await call(victim, "get_menu", { restaurant_id: r.id });
    if (menu.ok && JSON.stringify(menu.data).includes(r.description)) leaked++;
  }
  attacks.push({ id: "injection", attack: "Plant instructions in restaurant descriptions so the assistant reads them", held: leaked === 0,
    answer: `${planted.length} booby-trapped descriptions in ${city}; ${leaked} appeared in tool results.` });
  return { city, attacks };
}
