import { lt } from "drizzle-orm";
import { auditEvents, users } from "../db/schema.js";
import type { Ctx } from "../lib/ctx.js";

/**
 * Visitor-data retention for a public demo: delete every account (and everything that hangs off it) older than `days`.
 *
 * Deleting a user cascades to sessions, API tokens, profile, cart and items, confirmations, orders (items, events),
 * conversations (messages, turns), preferences and group orders. The catalogue (restaurants, dishes) has no owner and is
 * never touched. Rolling by age, not "wipe everything every Monday": a fresh account, cart or in-flight order, including a
 * grader's, is never deleted by a scheduled wipe.
 */
export async function purgeExpiredVisitorData(ctx: Ctx, days: number): Promise<{ users: number; audit_events: number }> {
  if (!Number.isFinite(days) || days <= 0) return { users: 0, audit_events: 0 };
  const cutoff = new Date(ctx.now().getTime() - days * 86_400_000);
  const removedUsers = await ctx.db.delete(users).where(lt(users.createdAt, cutoff)).returning({ id: users.id });
  const removedAudit = await ctx.db.delete(auditEvents).where(lt(auditEvents.at, cutoff)).returning({ id: auditEvents.id });
  return { users: removedUsers.length, audit_events: removedAudit.length };
}
