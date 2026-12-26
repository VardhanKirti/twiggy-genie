import type { Db } from "../db/client.js";
/** Everything a service needs. `now` is injectable so tests use a fake clock. */
export interface Ctx { db: Db; now: () => Date; confirmationTtlSeconds: number; simSpeed: number;
  /** Set only for a person's OAuth-connected assistant: over-limit orders then need their tap on this page. */
  approvalUrl?: string;
  /** Server-selected mode for external test clients. Never taken from tool arguments. */
  mcpApproval?: "form" | "challenge" | "accepted";
}
export const systemCtx = (db: Db, o: Partial<Omit<Ctx, "db">> = {}): Ctx => ({
  db, now: () => new Date(), confirmationTtlSeconds: 300, simSpeed: 1, ...o,
});
