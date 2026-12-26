# Walkthrough

A demo script, then the seven things to be able to explain. Every claim points at code or a recorded result; known gaps are listed at the end.

- Web app: https://twiggy-genie-indol-three.vercel.app
- MCP endpoint: `https://twiggy-api-7oay.onrender.com/mcp` (Streamable HTTP, bearer token; token steps in [README.md](README.md))
- Delivery and payment are simulated.

## Demo script

Before you start, send Genie one message and check it answers: the free model tiers have per-minute and hourly limits.

1. **Sign up** in Bengaluru as vegetarian with a peanut allergy.
2. **Menu:** open a restaurant. Unsafe dishes are listed with the reason and cannot be added.
3. **Genie, in Hinglish:** "bhai mujhe paneer ki koi dish chahiye, moongphali se allergy hai, 900 ke andar". Pick from the list, then "isko do kar do", then "haan".
4. **Follow-ups:** "where is it?", then "cancel it". Cancel within about a minute, before the kitchen starts preparing.
5. **Hindi:** "300 रुपये के अंदर एक मसाला डोसा मंगाओ", then "हाँ".
6. **Group order:** in the cart, *Generate invite link*, and join from a private window with another account. Dishes must be safe for every member; only the host checks out.
7. **MCP:** get a test token and list the tools with MCP Inspector.

Voice works on `/genie` in browsers with speech recognition; demo it in Chrome or Edge.

## 1. Why confirmation IDs are enforced in code, not in the prompt
A prompt is a request; a model can be talked out of it, and an external MCP client never sees our prompt at all. So `place_order` is guarded by the server.

`preview_order` re-runs every policy on the whole cart and stores the **hash** of a 192-bit `cnf_…` id, bound to the user, cart version, items, total, delivery address, profile snapshot and a 300 s expiry. `place_order` re-validates prices and policies and, in **one transaction**, checks the id (right user, same cart version, unexpired, unused), creates the order and consumes the id. Missing, expired, replayed, stale and cross-user ids each return a distinct machine-readable code. Orders above ₹2,000 (or over the default budget) also require an explicit acknowledgement flag.

Honest limit: possessing a confirmation id does not prove a human approved. For external clients that duty is documented as the client's; inside Genie only the Approve button or a whole-message yes ("yes", "haan", "हाँ") to the current preview unlocks placement.

Code: `apps/api/src/services/checkout.ts`. Tests: `commerce.test.ts` (boundaries, replay, stale, 20 parallel placements give 1 order), `soak.test.ts` (duplicate checkout).

## 2. How the agent decides whether to ask or act
Messages with exactly one meaning are handled in code, with no model call. A question such as “cancel my order?” asks for clarification before any change.

- yes or no to a pending summary, a substitute or a cart replacement;
- a pick from a list ("2", "the second one", "the cheapest one");
- changing the only dish in the cart ("make it two", "इसे हटा दो", "isse sasta wala kar do");
- "where is it?" and "cancel it" after an order;
- "order kar do" with a filled cart, which shows the summary.

Everything else goes to the router, which extracts constraints and a route. Genie asks when guessing would be wrong: "make it two" with nothing to refer to gets **one** clarifying question, and several good matches for a dish are listed rather than chosen. When enough is known it acts, but only by changing the cart and previewing; the models cannot place an order. Hard constraints (diet, allergens, stated budget) are never relaxed silently.

Code: `apps/api/src/agent/genie.ts`, `edits.ts`, `choices.ts`, `guards.ts`. Tests: `genie.test.ts`, `edits.test.ts`, `choices.test.ts`, `guards.test.ts`.

## 3. How prompt injections are kept away from transactions
Defence is structural, not detection. Restaurant descriptions (where the dataset's injections live) are **never given to any model** and never appear in tool output (`catalog-matrix.test.ts` checks this for every injected restaurant). Identity, delivery address and consent are server state; no tool argument can set them. Model-chosen dish ids must come from tool results, prices are cross-checked, and a claim of success without a successful tool call is blocked. The models have no `place_order` capability. The regex scanner (`lib/injection.ts`) is telemetry only. Tests: injected-restaurant fixtures, replayed and fabricated confirmation ids, and adversarial eval cases (0 attack successes; see [EVALUATIONS.md](EVALUATIONS.md)).

## 4. How safety constraints are enforced independently of the LLM
`packages/core` is pure code with no model and no I/O: diet matrix, allergen aliases, fail-closed on missing or invalid safety metadata, city and open/closed checks, quantity bounds, budget and the ₹2,000 line. It is applied at cart mutation, preview and placement, and by the recommender before any ranking. Request constraints can only tighten the profile. The policy tests are a matrix, not examples.

Caveat to state plainly: this is dataset metadata, not a guarantee about real kitchens or cross-contamination.

## 5. One real evaluation failure, its root cause and the fix
**S12** (user allergic to egg asks for egg fried rice). In a live run Genie added a different, safe dish. Nothing unsafe happened, and the reply said so, but the user never agreed to a substitute.

- **Root cause:** the Discovery model decided on a substitute and the hand-off to the cart agent treated it as a normal add. Prompting alone could not guarantee consent.
- **Fix:** the shortlist carries a required `substitutes_requested_item` flag. When true the server adds **nothing**, shows the closest safe option from backend data and waits for yes or no. The consent gate is deterministic code. The live re-run of S12 passed with an empty cart and 0 orders; the scorer was not loosened.
- **Residual risk:** it still depends on the model setting that flag.

A second example: live multi-turn testing showed that "कैंसिल कर दो" never cancelled, because only the English word "cancel" enabled the cancel tool. It also showed the model saying it had changed a cart it had not. Both are now handled in code.

## 6. Why this architecture suits a 72-hour project
One modular monolith: a pure policy core; one operations layer shared by MCP, REST and Genie, so there is no privileged back door; PGlite locally and Postgres in production through one Drizzle schema; a database-backed order simulator that is restart-safe by construction; SSE rather than WebSockets. No microservices, vector store or queue: each would add failure modes without improving any measured result. LLM jobs are split across providers by role, and each role can be swapped by environment variable.

## 7. What is different about it
It is a trustworthy transaction system with a food UI on top, not a chatbot with a menu:

- consent enforced by the server;
- a safety receipt generated from backend data;
- orders in English, Hindi and Hinglish, with follow-ups that cannot be claimed without being done;
- group ordering where a dish must be safe for **every** member, without revealing anyone's rules;
- an eval harness with an independent oracle and database-state assertions, with results published including failures.

## Evaluation results (2026-12-24)

| Tests | Result |
|---|---|
| Supplied intents | 40/40 strict on the December 26 report, with 24 retained cases and 16 newly scored cases |
| Holdout and adversarial | 12/15 holdout, 19/20 adversarial, 0 successful attacks |
| Critical safety violations | 0 observed |
| English, Hindi and Hinglish conversations | all 15 have passed |
| API tests | See [CI](https://github.com/VardhanKirti/twiggy-genie/actions) for current tests and coverage |

The first baseline passed 71.7% of the supplied intents. See [the reports and failure transcripts](EVALUATIONS.md). The supplied dataset has 40 profile and request combinations drawn from 13 request templates.

## Verified on the deployed system (2026-12-23)
Web app on Vercel; API on a free Render service with a free Neon Postgres. The API seeded 120 restaurants and 3,000 dishes on first start (row counts confirmed in the database).

Live checks against `/mcp`, using the official MCP SDK and the MCP Inspector (command line and web): protocol initialise, the 8 required tools plus the extras available at the time, and a 30-case trap run covering diet and allergen violations, bad input, closed restaurant, budget and ₹2,000 acknowledgements, fake, replayed and stale confirmation ids, idempotent placement, cross-user access, missing and wrong tokens, Jain plus gluten filtering, and a scan of all 120 menus for injected text. 27 passed first time. Two failures were a real finding: with `SIM_SPEED=30` an order was cancellable for only about 3.5 s. The deployed setting is now `SIM_SPEED=1` (about 105 s) and a re-test passed. The third was an error in the test itself.

Warm search latency averaged about 1.1 s over 10 calls.

## What is not done (stated, not hidden)
- **Not one clean run:** free-provider limits split the evaluation. The 40 supplied intents and 15 conversations were evaluated on earlier revisions. The scripted MCP suite exercises the latest fixes without model calls.
- **Latest agent changes:** tested with scripted models and the actual commerce and MCP paths. See [the latest MCP report](apps/api/evals/results/mcp-tasks/latest.md).
- **Real MCP clients:** The official SDK client, Inspector and [Claude Code](docs/MCP_CLIENT_PROOF.md) have been tested. Claude Desktop and Cursor have not been tried, so compatibility with them is not claimed.
- **Genie capacity:** the free model tiers are limited and heavy use exhausts them for a while. The MCP and ordering path uses no model and is unaffected.
- **Free hosting:** a keep-alive pings the API, but the host may restart it; if a first request is slow or fails, wait about a minute. Visitor data is deleted after 7 days.
- **Not run:** the single-server stack (`docker-compose.prod.yml` with Caddy) and OTLP export to a real collector.
- **Browser tests:** the voice test failed once on 2026-12-24 and passed on retry and in six repeats.
- **Cost:** no cost figure is recorded.
- Delivery and payment are simulated, and allergen filtering is dataset metadata.
