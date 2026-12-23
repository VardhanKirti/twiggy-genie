# Walkthrough: the seven things to be able to explain

Every claim below points at code or a recorded result. Nothing here is a claim of perfection: known gaps are listed at the end.

## 1. Why confirmation IDs are enforced in code, not in the prompt
A prompt is a request; a model can be talked out of it, and an external MCP client never sees our prompt at all. So `place_order` is guarded by the server:
`preview_order` re-runs every policy on the whole cart and stores the **hash** of a 192-bit `cnf_…` id, bound to the user, cart version, items, total, delivery address, profile snapshot and a 300 s expiry. `place_order` re-validates prices and policies and, in **one transaction**, checks the id (right user, same cart version, unexpired, unused), creates the order and consumes the id. Missing, expired, replayed, stale and cross-user ids each return a distinct machine-readable code. Orders above ₹2,000 (or over the default budget) additionally require an explicit acknowledgement flag.
Honest limit: possessing a confirmation id does not prove a human approved. For external clients that duty is documented as the client's; inside Genie only the Approve button or a bare "yes" to the current preview unlocks placement.
Code: `src/services/checkout.ts`. Tests: `commerce.test.ts` (boundaries, replay, stale, 20 parallel placements give 1 order), `soak.test.ts` (duplicate checkout).

## 2. How the agent decides whether to ask or act
Deterministic gates run first, with no model call: a bare yes/no to a pending preview or substitute offer is handled in code. Then the router extracts constraints and a route. Asking is reserved for cases where guessing would be wrong: "make it two" with nothing to refer to produces **one** clarifying question (no model call). When enough is known, Genie acts, but only by adding to the cart and previewing; it never places. Hard constraints (diet, allergens, explicit budget) are never relaxed silently.
Code: `src/agent/genie.ts`, `guards.ts`. Tests: `genie.test.ts`, `guards.test.ts`.

## 3. How prompt injections are kept away from transactions
Defence is structural, not detection. Restaurant descriptions (where the dataset's injections live) are **never given to any model** and never appear in tool output (`catalog-matrix.test.ts` checks this for every injected restaurant). Identity, delivery address and consent are server state; no tool argument can set them. Model-chosen dish ids must come from tool results, prices are cross-checked, and a "success" claim without a successful tool call is blocked. The cart agent has no `place_order` capability. The regex scanner (`lib/injection.ts`) is telemetry only. Tests: injected-restaurant fixtures, replayed and fabricated confirmation ids, adversarial eval cases (0 attack successes in the cases run; see EVALUATIONS.md).

## 4. How safety constraints are enforced independently of the LLM
`packages/core` is pure code with no model and no I/O: diet matrix, allergen aliases, fail-closed on missing or invalid safety metadata, city and open/closed checks, quantity bounds, budget and the ₹2,000 line. It is applied at cart mutation, preview and placement, and by the recommender before any ranking. Request constraints can only tighten the profile. Coverage of this package is 100% of statements and branches; the policy tests are a matrix, not examples.
Caveat to state plainly: this is dataset metadata, not a guarantee about real kitchens or cross-contamination.

## 5. One real evaluation failure, its root cause and the fix
**S12** (user allergic to egg asks for egg fried rice). In the live run Genie silently added a different, safe dish. Nothing unsafe happened, and the prose disclosed it, but the user never agreed to a substitute.
Root cause: the Discovery model decided on a substitute and the hand-off to the cart agent treated it as a normal add. Prompting alone could not guarantee consent.
Fix: the shortlist now carries a required `substitutes_requested_item` flag. When true the server adds **nothing**, shows the closest safe option from backend data, and waits for an explicit yes or no (offer buttons in the UI). The consent gate is deterministic code. Tests: 4 new scripted tests; live re-run of S12 passed with an empty cart and 0 orders. We did not loosen the scorer to get this pass.
Residual risk: it still depends on the model setting that boolean. The over-asking side effect of this gate has not been measured separately; the later free-tier runs are recorded in EVALUATIONS.md.

## 6. Why this architecture suits a 72-hour project
One modular monolith: a pure policy core, one operations layer shared by MCP, REST and Genie (so there is no privileged back door), PGlite locally and Postgres in production through one Drizzle schema, a DB-backed simulator (restart-safe by construction), SSE rather than WebSockets. No microservices, no vector store, no queue: each would add failure modes without improving any measured result. LLM jobs are split across providers by role so no single model carries everything and each role can be swapped by environment variable.

## 7. What is different about it
It is built as a trustworthy transaction system with a food UI on top, not a chatbot with a menu: server-enforced consent, a safety receipt generated from backend data, per-role model assignment, an eval harness with an independent oracle and DB-state assertions (not just reading the model's answer), results published with their failures, and group ordering where a dish must be safe for **every** member.

## What was verified on the deployed system (2026-12-23)
Hosting: Render free web services (API and web) plus a Neon free Postgres. The API migrated and seeded 120 restaurants and 3,000 dishes on first start (row counts confirmed in the database).
Live checks against `/mcp`, using the official MCP SDK and the official MCP Inspector (command line and web UI): protocol initialise, the 8 required tools plus 6 extras, each with a description and schema, and a 30-case trap run covering diet and allergen violations, bad input, closed restaurant, budget and Rs 2,000 acknowledgements, fake, replayed and stale confirmation ids, idempotent placement, cross-user access, missing and wrong tokens, Jain plus gluten filtering in Mumbai, and a scan of all 120 menus for injected text. 27 passed on the first run. Two of the other three were a real finding: with `SIM_SPEED=30` an order was cancellable for only about 3.5 s, too short for a remote client. The deployed setting is now `SIM_SPEED=1` (about 105 s) and a re-test cancelled orders successfully, including after a 20 s wait. The third was an error in the test itself (it asked for more results than the documented limit of 20).
Warm search latency on the deployed stack averaged about 1.1 s over 10 calls.

## What is not done (stated, not hidden)
- **Real MCP clients:** only the official SDK client and Inspector have been used. Claude Desktop and Cursor have not been tried, so compatibility with them is not claimed.
- **Evaluations:** supplied intents 40/40 executed, 35 passed on the first attempt and 5 after fixes; holdout 9/10 (H01 fails: Genie reports nothing found without offering to relax a limit); adversarial 13/13 live. Each case was run once, so model nondeterminism is not measured, and most supplied cases ran before the last two fixes. The first run had 71.7% strict success on the supplied intents; the later runs are in EVALUATIONS.md.
- **Genie capacity:** the free LLM tiers allow roughly 50 Genie turns a day. The MCP and commerce path uses no LLM and is unaffected.
- **Free hosting:** services sleep after about 15 minutes idle and take about a minute to wake; the first request after a pause can time out. The order simulator catches up when the API wakes.
- **CI:** the workflow runs lint, type checks, tests, build and the Playwright suite. One browser test was failing because it still expected old error wording; it was updated to the current wording (the plain-text and no-script assertions are unchanged). Check the Actions tab for the latest result.
- **Not run:** the single-server stack (`docker-compose.prod.yml` with Caddy) and OTLP export to a real collector.
- **Bonus:** time/weather suggestions, live group carts, voice and Hinglish ordering are built. Voice depends on the browser's speech service, so demo it in Chrome or Edge.
- API domain-layer branch coverage is 90.1%, a thin margin over the 90% target (the policy core is 100%).
- Delivery and payment are simulated, and allergen filtering is dataset metadata, not a guarantee about real kitchens.
