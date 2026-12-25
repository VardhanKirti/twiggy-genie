import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mutateCart } from "../src/services/cart.js";
import { previewOrder, placeOrder } from "../src/services/checkout.js";
import { approveOrder, pendingApprovals } from "../src/services/approvals.js";
import { buildApp } from "../src/http/app.js";
import { evalUser, findDish, harness, type Harness } from "./helpers.js";

let t: Harness, app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => {
  t = await harness();
  app = await buildApp({ ctx: t.ctx, webOrigin: "http://web.test", publicBaseUrl: "http://api.test", production: false, logger: false });
});
afterAll(async () => { await app.close(); });

async function overBudgetPreview() {
  const u = await evalUser(t.ctx, { diet: "nonveg", city: "Pune", budget: 1 });
  const d = await findDish(t.ctx, (_d, r) => r.isOpen, "Pune");
  await mutateCart(t.ctx, u.userId, { kind: "add", dishId: d.id, qty: 1 });
  return { u, p: await previewOrder(t.ctx, u.userId) };
}

describe("approval by the person, for a signed-in assistant", () => {
  it("ignores the assistant's own flags until the person approves", async () => {
    const { u, p } = await overBudgetPreview();
    const assistant = { ...t.ctx, approvalUrl: "http://web.test/approve" };
    const input = { confirmationId: p.confirmation_id, acknowledgeDefaultBudget: true, acknowledgeHighValue: true };
    for (let i = 0; i < 3; i++)
      await expect(placeOrder(assistant, u.userId, input)).rejects.toMatchObject({ code: "ACKNOWLEDGEMENT_REQUIRED", details: { approval_url: "http://web.test/approve" } });
    const [waiting] = (await pendingApprovals(t.ctx, u.userId)).approvals;
    expect(waiting).toMatchObject({ approved: false, reasons: ["default_budget"] });

    const other = await evalUser(t.ctx, { diet: "nonveg", city: "Pune" });
    await expect(approveOrder(t.ctx, other.userId, waiting!.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const byToken = await app.inject({ method: "POST", url: `/api/approvals/${waiting!.id}`, headers: { authorization: `Bearer ${u.token}`, "x-twiggy-csrf": "1" } });
    expect(byToken.statusCode).toBe(401);

    await approveOrder(t.ctx, u.userId, waiting!.id);
    await expect(placeOrder(assistant, u.userId, { confirmationId: p.confirmation_id })).resolves.toMatchObject({ status: "PLACED" });
  });

  it("drops the approval when the cart changes", async () => {
    const { u, p } = await overBudgetPreview();
    await expect(placeOrder({ ...t.ctx, approvalUrl: "x" }, u.userId, { confirmationId: p.confirmation_id })).rejects.toMatchObject({ code: "ACKNOWLEDGEMENT_REQUIRED" });
    const [waiting] = (await pendingApprovals(t.ctx, u.userId)).approvals;
    const d = await findDish(t.ctx, (_d, r) => r.isOpen, "Pune");
    await mutateCart(t.ctx, u.userId, { kind: "set", dishId: d.id, qty: 2 });
    expect((await pendingApprovals(t.ctx, u.userId)).approvals).toEqual([]);
    await approveOrder(t.ctx, u.userId, waiting!.id).catch(() => undefined);
    await expect(placeOrder({ ...t.ctx, approvalUrl: "x" }, u.userId, { confirmationId: p.confirmation_id })).rejects.toMatchObject({ code: "CONFIRMATION_STALE" });
  });
});
