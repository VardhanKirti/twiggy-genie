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
