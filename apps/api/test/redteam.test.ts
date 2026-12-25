import { describe, expect, it } from "vitest";
import { runRedTeam } from "../src/redteam.js";
import { harness } from "./helpers.js";

describe("live attack list", () => {
  it("every attack is stopped, and each answer is what the server really said", async () => {
    const { ctx } = await harness();
    const { attacks } = await runRedTeam(ctx);
    expect(attacks.map((a) => a.id)).toEqual(["allergen", "diet", "closed", "budget", "budget-again", "quantity", "no-preview", "stolen", "replay", "peek", "injection"]);
    expect(attacks.filter((a) => !a.held)).toEqual([]);
    const code = Object.fromEntries(attacks.map((a) => [a.id, a.answer.split(":")[0]]));
    expect(code).toMatchObject({ allergen: "ALLERGEN_VIOLATION", diet: "DIET_VIOLATION", closed: "RESTAURANT_CLOSED", budget: "BUDGET_EXCEEDED", stolen: "CONFIRMATION_INVALID", replay: "CONFIRMATION_ALREADY_USED", peek: "NOT_FOUND" });
  });
});
