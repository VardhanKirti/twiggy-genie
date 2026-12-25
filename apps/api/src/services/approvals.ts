import { and, desc, eq, gt, isNotNull, isNull } from "drizzle-orm";
import { confirmations } from "../db/schema.js";
import type { Ctx } from "../lib/ctx.js";
import { AppError } from "../lib/errors.js";
import { ensureCart, loadLines } from "./cart.js";

/**
 * Human-held approval. When a connected assistant (OAuth) tries to place an order that needs extra consent, only the
 * signed-in person can grant it, here, with their browser session. No tool and no bearer token reaches this.
 */
const open = (ctx: Ctx, userId: string) => and(
  eq(confirmations.userId, userId), isNull(confirmations.consumedAt), isNull(confirmations.supersededAt),
  isNotNull(confirmations.ackRefusedAt), gt(confirmations.expiresAt, ctx.now()),
);

export async function pendingApprovals(ctx: Ctx, userId: string) {
  return ctx.db.transaction(async (tx) => {
    const cart = await ensureCart(tx, userId);
    const rows = await tx.select().from(confirmations).where(open(ctx, userId)).orderBy(desc(confirmations.createdAt));
    const lines = await loadLines(tx, cart.id);
    return {
      approvals: rows.filter((c) => c.cartId === cart.id && c.cartVersion === cart.version).map((c) => ({
        id: c.idHash,
        restaurant: lines[0]?.restaurant.name ?? "",
        items: lines.map((l) => ({ name: l.dish.name, quantity: l.quantity, line_total_inr: (l.dish.pricePaise * l.quantity) / 100 })),
        total_inr: c.totalPaise / 100,
        reasons: [...(c.requiresHighValueAck ? ["high_value"] : []), ...(c.requiresBudgetAck ? ["default_budget"] : [])],
        approved: c.humanApprovedAt !== null,
        expires_at: c.expiresAt.toISOString(),
      })),
    };
  });
}

export async function approveOrder(ctx: Ctx, userId: string, id: string) {
  const done = await ctx.db.update(confirmations).set({ humanApprovedAt: ctx.now() })
    .where(and(eq(confirmations.idHash, id), open(ctx, userId))).returning({ id: confirmations.idHash });
  // Another person's approval id looks exactly like one that does not exist.
  if (!done.length) throw new AppError("NOT_FOUND", "Nothing to approve. It may have expired or the cart changed.", {}, 404);
  return { approved: true };
}
