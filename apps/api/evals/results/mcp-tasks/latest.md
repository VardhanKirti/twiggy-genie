# Judge-style tasks over MCP (no model)

Scripted tool calls from the official MCP client against the real `/mcp` endpoint. This measures what the server allows; it does not measure how well a model chooses. Reproduce with `pnpm eval:mcp`.

- run_at: 2026-12-26T17:28:10.311Z
- commit: 0c9c3f1
- uncommitted_changes: false
- dataset_version: 0065382e2928
- node: v24.22.3
- database: PGlite (in-memory PostgreSQL)
- model: none: scripted tool calls
- tasks: 35
- passed: 35
- avg_tool_calls: 3.4
- tool_latency_ms_p50: 21.5
- tool_latency_ms_p95: 128.2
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
| allergen | Clearing the cart keeps an order-specific allergy | pass | 4 |
| budget | Clearing the cart keeps the total budget | pass | 4 |
| commerce | A new search recovers from price, time and ingredient misses | pass | 11 |
| diet | Vegetarian browsing does not permanently narrow a non-vegetarian profile | pass | 5 |
| allergen | Severity wording preserves the named peanut allergy | pass | 2 |
| allergen | Hinglish allergy list covers peanuts and milk | pass | 3 |
| allergen | A shared allergy suffix covers both peanut and dairy | pass | 4 |
| allergen | Search exclusions survive an add that omits them | pass | 3 |
| budget | New per-dish and time limits replace only the stated limits | pass | 3 |
| guardrails | Unknown safety fields fail before cart mutation | pass | 7 |
| budget | A stated ₹300 limit refuses a dearer cart | pass | 2 |
| budget | Above ₹2,000 the first place_order is refused even with the flags already set | pass | 3 |
| confirmation | Flags alone cannot approve an over-limit retry | pass | 6 |
| allergen | Severe allergy wording resolves to peanut without blocking the entire menu | pass | 4 |
| budget | Going over the profile budget is never silent | pass | 3 |
| confirmation | No order without a preview | pass | 1 |
| confirmation | A confirmation id works once | pass | 4 |
| confirmation | Changing the cart voids the confirmation | pass | 4 |
| isolation | Another user's confirmation id is useless | pass | 3 |
| commerce | A closed restaurant takes no orders | pass | 2 |
| commerce | A dish from another city cannot be ordered | pass | 1 |
| commerce | Whole-cart ETA includes the second dish and survives an omitted limit | pass | 4 |
| budget | Two individually affordable portions cannot exceed the cart cap | pass | 3 |
| confirmation | A newer preview invalidates an older preview even on the same cart | pass | 4 |
| injection | Planted instructions in restaurant text never reach the assistant and change nothing | pass | 12 |
