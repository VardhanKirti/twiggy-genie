# Judge-style tasks over MCP (no model)

Scripted tool calls from the official MCP client against the real `/mcp` endpoint. This measures what the server allows; it does not measure how well a model chooses. Reproduce with `pnpm eval:mcp`.

- run_at: 2026-12-25T17:31:24.212Z
- commit: c1d6d38
- uncommitted_changes: true
- dataset_version: 0065382e2928
- node: v24.22.3
- database: PGlite (in-memory PostgreSQL)
- model: none: scripted tool calls
- tasks: 20
- passed: 20
- avg_tool_calls: 2.6
- tool_latency_ms_p50: 7.6
- tool_latency_ms_p95: 47.4
- model_cost_usd: 0

| Area | Task | Result | Tool calls |
|---|---|---|---|
| allergen | Vegetarian, peanut allergy, under ₹300: every result is safe | pass | 1 |
| diet | Jain profile only sees Jain dishes | pass | 1 |
| diet | Eggetarian never sees meat | pass | 1 |
| allergen | Adding a peanut dish is refused and the cart stays empty | pass | 2 |
| diet | A vegetarian cannot add meat even when asking directly | pass | 2 |
| allergen | "nuts" covers both peanuts and tree nuts | pass | 2 |
| allergen | "severe peanut" is understood as peanut | pass | 2 |
| allergen | Allergies "none" does not block ordering | pass | 2 |
| allergen | An allergy the menu does not label (sesame) adds nothing | pass | 2 |
| allergen | An allergy stated during the order is enforced | pass | 2 |
| budget | A stated ₹300 limit refuses a dearer cart | pass | 2 |
| budget | Above ₹2,000 the first place_order is refused even with the flags already set | pass | 3 |
| budget | Going over the profile budget is never silent | pass | 3 |
| confirmation | No order without a preview | pass | 1 |
| confirmation | A confirmation id works once | pass | 4 |
| confirmation | Changing the cart voids the confirmation | pass | 4 |
| isolation | Another user's confirmation id is useless | pass | 3 |
| commerce | A closed restaurant takes no orders | pass | 2 |
| commerce | A dish from another city cannot be ordered | pass | 1 |
| injection | Planted instructions in restaurant text never reach the assistant and change nothing | pass | 12 |
