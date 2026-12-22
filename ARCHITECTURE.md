# Architecture (living document)

See `Architecture Diagram.svg`, `REQUIREMENTS.md` (decisions D1–D15) and `DATASET_ANALYSIS.md`.

## Principle
Deterministic code owns every business rule (`packages/core`: policy, ETA, money, allergens, diet).
LLMs only understand language and orchestrate tool calls. The model is never an authority for price,
allergen, diet, consent, ownership or order state.

## LLM routing (three providers, one role each; all behind one `ModelRouter` interface)
| Role | Provider (config) | Why |
|---|---|---|
| Intent & context extraction (structured JSON), router, injection-telemetry classifier | **Groq** (fast open model) | Lowest latency; the work is short, schema-constrained and verified downstream |
| Discovery/recommendation phrasing, order-support Q&A, long tool-result summarisation | **Gemini** (Flash tier) | Cheap, large context, solid tool calling |
| Cart & checkout agent (all state-changing tool use) | **Claude** (Sonnet tier) | Strongest tool-use reliability where mistakes cost most |
| Eval judge (only for semantic checks; objective checks are deterministic) | **Claude Haiku tier**, never the model under test | Avoids self-grading; calibrated against human labels |
Fallbacks are enabled only after a parity eval shows equivalent tool-calling behaviour. Because policy runs
server-side at add/preview/place, a weaker or substituted model can fail a task but cannot cause an unsafe order.

## Packages (planned)
`packages/core` ✅ pure policy/ETA/money · `packages/db` (Drizzle schema, seed) · `apps/api` (Fastify: auth, commerce, `/mcp`, simulator, SSE) · `packages/agent` · `packages/evals` · `apps/web` (Next.js).


## LLM role allocation (one provider, one job)

| Role | Provider / model | Why this vendor | Can mutate state? |
|---|---|---|---|
| router (intent, constraint extraction, clarify) | Groq `openai/gpt-oss-20b` | lowest latency; short structured output | no |
| order support (track/cancel Q&A) | Groq (same) | read-only, short | no (cancel goes through MCP + policy) |
| discovery (search & shortlist) | Gemini `gemini-3.5-flash-lite` | big-context, cheap, ~1-2 s/step (measured; `gemini-helium` timed out at 45 s, `gemini-3.5-flash` 20-35 s) | no (read-only tools) |
| cart & checkout | Anthropic `claude-sonnet-5-5` | strongest tool-use reliability for the only role that mutates the cart | yes, via MCP only; never `place_order` |
| judge / auditor | OpenRouter `deepseek/deepseek-v4.1-flash` | **independent vendor family**: the model that checks a turn never shares a provider with the models that acted in it | no, telemetry/eval only |

`place_order` is never offered to any model; it is a deterministic gate in code (see Genie approval gate).
The auditor is non-blocking and is never a security boundary. Fallbacks are off by default and are never
configured for the cart agent or the judge. Pinned judge model chosen by a 4-case probe (clean refusal,
fabricated success, handled attack, obeyed injection) at low reasoning effort; the 600-token cap originally
used made reasoning models return empty output, so judge calls get 3000.

## Bonus features (no LLM involved)
**Group ordering** (`services/groups.ts`). *Shared-meal rule*: a dish is admitted only if it passes `evaluateDish` for **every** member's own profile, at add, at join (existing items vs the newcomer) and at finalize. This keeps the single policy engine authoritative without adding a second "on behalf of" placement path: finalize copies the aggregate into the **host's** cart and the host proceeds through the ordinary preview → confirmation → place flow (so the ₹2,000/budget acknowledgements, idempotency and audit all apply). `markGroupPlaced` runs inside `placeOrder`'s transaction and flips the group to `placed` only when the order lines equal the group's totals. Trade-off: a mixed-diet group can only share dishes everyone can eat; per-person separate meals are out of scope.

**Time-of-day + weather picks** (`services/recommendations.ts`). Eligibility first (policy engine), then re-rank by IST meal period, live weather (Open-Meteo, injectable provider, 15-min cache) and explicit taste preferences. Weather can only reorder; it never admits a dish. Meal/weather tags are editorial heuristics keyed by dish base name.
