import { markOrdersActive } from "../lib/activity.js";
import { and, eq, isNull } from "drizzle-orm";
import { evaluateCart, type RequestConstraints, type AckKind } from "@twiggy/core";
import type { Db } from "../db/client.js";
import { cartItems, carts, confirmations, groupOrders, orderEvents, orderItems, orders } from "../db/schema.js";
import type { Ctx } from "../lib/ctx.js";
import { AppError } from "../lib/errors.js";
import { STAGE_SECONDS } from "../lib/lifecycle.js";
import { canonicalJson, newId, randomToken, sha256 } from "../lib/ids.js";
import { cartEta, cartLimits, ensureCart, hardCap, tightenRequest, type CartRequest, loadLines, toPolicyLines, violationsToError, type LoadedLine } from "./cart.js";
import { assertShareIncluded, validateGroupCheckout } from "./groups.js";
import { constraintsFor, lockedProfile, type ProfileRow } from "./profile.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Everything a human approval is bound to. Recomputed from LIVE data at placement:
 * if any price, availability, item, quantity, address, budget or safety-profile field differs, the
 * confirmation is stale. This is why consent cannot be replayed against a changed order.
 */
function snapshotHash(userId: string, cartId: string, version: number, lines: LoadedLine[], p: ProfileRow, cap: number | null, request: RequestConstraints, groupId: string | null): string {
  return sha256(canonicalJson({
    userId, cartId, version, groupId, requestDiet: request.diet, requestAllergens: [...(request.extraAllergens ?? [])].sort(),
    maxEtaMinutes: request.maxEtaMinutes,
    maxPricePaise: request.maxPricePaise,
    items: lines.map((l) => ({ d: l.dish.id, q: l.quantity, p: l.dish.pricePaise, open: l.restaurant.isOpen })),
    address: { line: p.addressLine, city: p.city, lat: p.lat, lng: p.lng },
    safety: { diet: p.diet, allergens: [...p.allergens].sort(), budget: p.defaultBudgetPaise, cap },
  }));
}

export async function previewOrder(ctx: Ctx, userId: string, opts: CartRequest = {}) {
  const result = await ctx.db.transaction(async (tx) => {
    const profile = await lockedProfile(tx, userId);
    const cart = await ensureCart(tx, userId);
    const cap = hardCap(cart.maxTotalPaise, opts.maxTotalPaise, opts.replaceMaxTotal);
    const lines = await loadLines(tx, cart.id);
    if (cart.groupId && cart.restaurantId) await validateGroupCheckout(tx, cart.groupId, userId, cart.restaurantId, ctx.now(), lines.map(l => ({ dishId: l.dish.id, quantity: l.quantity })));
    else await assertShareIncluded(tx, userId, cart.restaurantId, ctx.now(), lines.map(l => ({ dishId: l.dish.id, quantity: l.quantity })));
    const safety = tightenRequest(cartLimits(cart.requestSafety), opts);
    const cons = constraintsFor(profile, { ...safety, maxTotalPaise: cap ?? undefined });
    const ev = evaluateCart(cons, toPolicyLines(lines));
    if (!ev.ok) throw violationsToError(ev.violations);
    const { eta, violation } = cartEta(lines, profile, safety.maxEtaMinutes);
    if (violation) throw violationsToError([violation]);
    await tx.update(carts).set({ requestSafety: safety, maxTotalPaise: cap }).where(eq(carts.id, cart.id));

    // A new preview supersedes any earlier open confirmation for this cart.
    await tx.update(confirmations).set({ supersededAt: ctx.now() })
      .where(and(eq(confirmations.cartId, cart.id), isNull(confirmations.consumedAt), isNull(confirmations.supersededAt)));

    const id = `cnf_${ctx.mcpApproval === "form" ? "form_" : ""}${randomToken(24)}`; // 192 bits
    const expiresAt = new Date(ctx.now().getTime() + ctx.confirmationTtlSeconds * 1000);
    await tx.insert(confirmations).values({
      idHash: sha256(id), userId, cartId: cart.id, cartVersion: cart.version,
      snapshotHash: snapshotHash(userId, cart.id, cart.version, lines, profile, cap, safety, cart.groupId),
      totalPaise: ev.totalPaise, requiresHighValueAck: ev.requiredAcks.includes("high_value"),
      requiresBudgetAck: ev.requiredAcks.includes("default_budget"), expiresAt,
    });
    return { profile, id, expiresAt, lines, ev, cap, version: cart.version, cons, eta, maxEtaMinutes: safety.maxEtaMinutes };
  });

  const { profile, lines, ev, cons } = result;
  const r = lines[0]!.restaurant;
  const eta = result.eta;
  return {
    confirmation_id: result.id,
    expires_at: result.expiresAt.toISOString(),
    expires_in_seconds: ctx.confirmationTtlSeconds,
    cart_version: result.version,
    restaurant: { restaurant_id: r.id, name: r.name },
    items: lines.map((l) => ({
      dish_id: l.dish.id, name: l.dish.name, quantity: l.quantity, unit_price_inr: l.dish.pricePaise / 100,
      line_total_inr: (l.dish.pricePaise * l.quantity) / 100, veg_type: l.dish.vegType, spice_level: l.dish.spiceLevel, allergens: l.dish.allergens,
    })),
    total_inr: ev.totalPaise / 100,
    total_paise: ev.totalPaise,
    eta,
    delivery: { address: profile.addressLine, city: profile.city },
    safety_receipt: {
      ...(eta && result.maxEtaMinutes !== undefined ? { delivery_time: { max_minutes: result.maxEtaMinutes, estimated_minutes: eta.minutes, pass: true } } : {}),
      diet: { required: cons.diet, pass: true },
      allergens: { avoiding: cons.allergens, unrecognised: cons.unknownAllergens, ...(cons.avoidFish ? { note: "Fish avoided by serving only vegetarian or egg dishes." } : {}), pass: true },
      restaurant_open: { pass: true },
      price_verified: { pass: true, source: "live catalogue" },
      budget: {
        ...(cons.maxPricePaise === undefined ? {} : { per_dish_cap_inr: cons.maxPricePaise / 100 }),
        request_cap_inr: result.cap ? result.cap / 100 : null,
        default_budget_inr: profile.defaultBudgetPaise ? profile.defaultBudgetPaise / 100 : null,
        pass: true, default_budget_exceeded: ev.requiredAcks.includes("default_budget"),
      },
      disclaimer: "Checked against catalogue metadata only. This is not a guarantee against real-world cross-contamination.",
    },
    requires_acknowledgement: ev.requiredAcks,
    simulated: { delivery: true, payment: true, note: "Demo platform: no real food is ordered and no money is charged." },
    next_step: "Show this summary to the user. Call place_order ONLY after the user explicitly approves THIS summary"
      + (ev.requiredAcks.length ? ` and also explicitly acknowledges: ${ev.requiredAcks.join(", ")}.` : "."),
  };
}

export interface PlaceInput {
  confirmationId: string;
  acknowledgeHighValue?: boolean | undefined;
  acknowledgeDefaultBudget?: boolean | undefined;
  approvalCode?: string | undefined;
  idempotencyKey?: string | undefined;
}

export async function placeOrder(ctx: Ctx, userId: string, input: PlaceInput) {
  const outcome = await ctx.db.transaction(async (tx): Promise<string | { refusal: AppError }> => {
    const profile = await lockedProfile(tx, userId);
    // Unknown id and another user's id are indistinguishable by design (no existence oracle).
    const [found] = await tx.select().from(confirmations)
      .where(and(eq(confirmations.idHash, sha256(input.confirmationId)), eq(confirmations.userId, userId))).limit(1);
    if (!found) throw new AppError("CONFIRMATION_INVALID", "Unknown confirmation id. Call preview_order first.");

    // Idempotent client retry: same key → same order, never a second one.
    if (input.idempotencyKey) {
      const [dup] = await tx.select({ id: orders.id }).from(orders)
        .where(and(eq(orders.userId, userId), eq(orders.idempotencyKey, input.idempotencyKey))).limit(1);
      if (dup) {
        if (found.orderId !== dup.id) throw new AppError("CONFLICT", "Idempotency key belongs to another preview.", {}, 409);
        return dup.id;
      }
    }
    const cart = await ensureCart(tx, userId); // locks the cart row: serialises concurrent placements
    const [conf] = await tx.select().from(confirmations).where(eq(confirmations.idHash, found.idHash)).for("update");
    if (!conf) throw new AppError("CONFIRMATION_INVALID", "Unknown confirmation id. Call preview_order first.");

    if (conf.consumedAt) throw new AppError("CONFIRMATION_ALREADY_USED", "This confirmation was already used.", { existing_order_id: conf.orderId });
    if (conf.supersededAt || conf.cartId !== cart.id || conf.cartVersion !== cart.version)
      throw new AppError("CONFIRMATION_STALE", "The cart changed after this preview. Call preview_order again.");
    if (conf.expiresAt.getTime() <= ctx.now().getTime())
      throw new AppError("CONFIRMATION_EXPIRED", "This confirmation expired. Call preview_order again.");

    const lines = await loadLines(tx, cart.id);
    if (cart.groupId && cart.restaurantId) await validateGroupCheckout(tx, cart.groupId, userId, cart.restaurantId, ctx.now(), lines.map(l => ({ dishId: l.dish.id, quantity: l.quantity })));
    else await assertShareIncluded(tx, userId, cart.restaurantId, ctx.now(), lines.map(l => ({ dishId: l.dish.id, quantity: l.quantity })));
    if (snapshotHash(userId, cart.id, cart.version, lines, profile, cart.maxTotalPaise, cart.requestSafety, cart.groupId) !== conf.snapshotHash)
      throw new AppError("CONFIRMATION_STALE", "Prices, availability or your profile changed. Call preview_order again.");

    // Re-run every safety rule against live data immediately before committing.
    const ev = evaluateCart(constraintsFor(profile, { ...cart.requestSafety, maxTotalPaise: cart.maxTotalPaise ?? undefined }), toPolicyLines(lines));
    if (!ev.ok) throw violationsToError(ev.violations);
    if (ev.totalPaise !== conf.totalPaise) throw new AppError("CONFIRMATION_STALE", "Total changed. Call preview_order again.");

    const missing: AckKind[] = ev.requiredAcks.filter((a) =>
      (a === "high_value" && !input.acknowledgeHighValue) || (a === "default_budget" && !input.acknowledgeDefaultBudget));
    // The first attempt on an order that needs extra approval is ALWAYS refused, even with the flags already set: a caller
    // cannot approve in advance. Returned, not thrown, so the refusal is committed.
    // A connected assistant cannot approve on the person's behalf: the flags are ignored until the person taps Approve.
    if (ev.requiredAcks.length && ctx.approvalUrl && !conf.humanApprovedAt) {
      await tx.update(confirmations).set({ ackRefusedAt: conf.ackRefusedAt ?? ctx.now() }).where(eq(confirmations.idHash, conf.idHash));
      return { refusal: new AppError("ACKNOWLEDGEMENT_REQUIRED",
        `This order needs the user's own approval (${ev.requiredAcks.join(", ")}). Ask them to open ${ctx.approvalUrl} and tap Approve, then call place_order again with the same confirmation_id.`,
        { required: ev.requiredAcks, total_inr: ev.totalPaise / 100, approval_url: ctx.approvalUrl }) };
    }
    // A fallback challenge is scoped to the refused preview and consumed with it. It proves a second
    // exchange, not human identity. A form-capable client must answer the server's own elicitation.
    const refusedAt = conf.ackRefusedAt ?? ctx.now();
    const approvalCode = sha256(`approval:${conf.idHash}:${refusedAt.toISOString()}`).slice(0, 24);
    // A client cannot downgrade a form-bound preview by resending it outside the negotiated session.
    if (ev.requiredAcks.length && input.confirmationId.startsWith("cnf_form_") && ctx.mcpApproval !== "form" && ctx.mcpApproval !== "accepted")
      throw new AppError("ACKNOWLEDGEMENT_REQUIRED", "Use the approval form in the original MCP session or request a fresh preview.");
    const needsChallenge = ctx.mcpApproval === "challenge" && input.approvalCode !== approvalCode;
    const needsForm = ctx.mcpApproval === "form";
    if (ev.requiredAcks.length && !conf.humanApprovedAt && (missing.length || !conf.ackRefusedAt || needsChallenge || needsForm)) {
      await tx.update(confirmations).set({ ackRefusedAt: refusedAt }).where(eq(confirmations.idHash, conf.idHash));
      const required = missing.length ? missing : ev.requiredAcks;
      return { refusal: new AppError("ACKNOWLEDGEMENT_REQUIRED",
        `Explicit user acknowledgement required: ${required.join(", ")}. Ask the user now, then retry with the same confirmation_id and the matching acknowledge_* flags.` +
          (ctx.mcpApproval === "challenge" ? " Include the approval_code returned here." : ""),
        { required, total_inr: ev.totalPaise / 100,
          ...(ctx.mcpApproval === "challenge" ? { approval_code: approvalCode } : {}),
          ...(needsForm && conf.ackRefusedAt && !missing.length ? {
            request_form: true, restaurant: lines[0]!.restaurant.name,
            items: lines.map(l => `${l.quantity} × ${l.dish.name}`),
          } : {}) }) };
    }

    // Atomic single-use consumption (guarded UPDATE) + order creation in the SAME transaction.
    const consumed = await tx.update(confirmations).set({ consumedAt: ctx.now() })
      .where(and(eq(confirmations.idHash, conf.idHash), isNull(confirmations.consumedAt))).returning({ h: confirmations.idHash });
    if (!consumed.length) throw new AppError("CONFIRMATION_ALREADY_USED", "This confirmation was already used.");

    const restaurant = lines[0]!.restaurant;
    const { eta, violation } = cartEta(lines, profile, cart.requestSafety.maxEtaMinutes);
    if (violation) throw violationsToError([violation]);
    if (!eta) throw new AppError("INTERNAL", "Cannot compute a delivery estimate; refusing to place order.", {}, 500);
    const now = ctx.now();
    const id = newId("ord");
    await tx.insert(orders).values({
      id, userId, restaurantId: restaurant.id, status: "PLACED", totalPaise: ev.totalPaise,
      addressLine: profile.addressLine, city: profile.city, lat: profile.lat, lng: profile.lng,
      etaMinutes: eta.minutes, prepMinutes: eta.prepMinutes, travelMinutes: eta.travelMinutes,
      idempotencyKey: input.idempotencyKey ?? null, placedAt: now,
      nextTransitionAt: new Date(now.getTime() + (STAGE_SECONDS.PLACED * 1000) / ctx.simSpeed),
    });
    await tx.insert(orderItems).values(lines.map((l) => ({
      orderId: id, dishId: l.dish.id, name: l.dish.name, unitPricePaise: l.dish.pricePaise, quantity: l.quantity,
    })));
    await tx.insert(orderEvents).values({ orderId: id, userId, status: "PLACED", at: now });
    await tx.update(confirmations).set({ orderId: id }).where(eq(confirmations.idHash, conf.idHash));
    if (cart.groupId) await tx.update(groupOrders).set({ status: "placed", orderId: id }).where(eq(groupOrders.id, cart.groupId));
    await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    await tx.update(carts).set({ restaurantId: null, groupId: null, requestSafety: {}, maxTotalPaise: null, version: cart.version + 1, updatedAt: now }).where(eq(carts.id, cart.id));
    return id;
  });
  if (typeof outcome !== "string") throw outcome.refusal;
  markOrdersActive(); // the order exists and has a future transition: wake the simulator worker
  const { getOrder } = await import("./orders.js");
  return getOrder(ctx, userId, outcome);
}
export type { Tx };

/** A negative form response ends this preview. Never invalidate a newer preview or a different user's order. */
export async function rejectApproval(ctx: Ctx, userId: string, confirmationId: string) {
  await ctx.db.update(confirmations).set({ supersededAt: ctx.now() }).where(and(
    eq(confirmations.userId, userId), eq(confirmations.idHash, sha256(confirmationId)),
    isNull(confirmations.supersededAt), isNull(confirmations.consumedAt),
  ));
}
