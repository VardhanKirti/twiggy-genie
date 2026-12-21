# Twiggy Genie — Requirements Traceability Matrix & Decisions

Status legend: ☐ not started · ◐ in progress · ☑ done **with evidence** (test/eval link filled in only when it exists).
No row is marked ☑ without executed evidence. Source of truth precedence: `ENGINEERING BLUEPRINT.docx` > dataset README > `AGENTS.md`.

## A. Official contract (verbatim from the Blueprint — non-negotiable)
| Req | Requirement | Planned implementation | Acceptance criteria | Evidence | Status |
|---|---|---|---|---|---|
| C1 | `POST /api/eval/token` `{diet,allergens,city,budget}` → `{token}`; fresh user per call; token = MCP bearer | `apps/api` route; creates isolated eval user + hashed bearer token; city-centroid address | 2 calls → 2 distinct users; token works on `/mcp`; invalid body → 400 | — | ☐ |
| C2 | MCP at `/mcp`, Streamable HTTP, bearer per user | official `@modelcontextprotocol/sdk`, stateless per-request transport | Inspector + SDK client list/call tools; no/invalid token → 401 | — | ☐ |
| C3 | 8 tools: `search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order, cancel_order` | zod in/out schemas, annotations, error codes | contract tests per tool; `get_menu(R001)`, `add_to_cart(D0001)` work | — | ☐ |
| C4 | IDs preserved (R001–R120, D0001–D3000) | idempotent seed from JSON | row counts + checksum test | — | ☐ |
| C5 | Public GitHub repo created after brief unlock | **user action** (needs their GitHub) | — | — | ☐ |
| C6 | README explains how to get a test token | README | copy-paste curl works | — | ☐ |

## B. Mandatory M1–M6 (Blueprint)
| Req | Requirement | Implementation | Acceptance | Status |
|---|---|---|---|---|
| M1 | Sign up/login; profile: address, diet, allergens, default budget; every cart/order owned by one user | Better Auth (email+password, httpOnly sessions) + `profiles`; all queries scoped by server-derived `userId` | cross-user cart/order/confirmation access tests → 0 leaks | ☐ |
| M2 | Search filters (cuisine, veg, price, rating, **ETA = prep + distance travel**), menus, carts, lifecycle PLACED→ACCEPTED→PREPARING→OUT_FOR_DELIVERY→DELIVERED by simulator; closed restaurants can't take orders | Drizzle domain services; haversine ETA; DB-backed simulator (leased jobs, restart-safe) | filter matrix tests; closed-restaurant rejected at add/preview/place; simulator restart test with fake clock | ☐ |
| M3 | Typed I/O schemas, per-user auth, real client; `place_order` never succeeds without valid unexpired confirmation id | Confirmation = 192-bit random id, **hash stored**, bound to user+cart version+items+total+address+profile hash+TTL, consumed atomically in order txn | missing/expired/replayed/cross-user/stale/tampered → typed error; concurrency: 20 parallel place → exactly 1 order | ☐ |
| M4 | Genie: NL ordering on same MCP tools; multi-turn (“make it two”, “swap paneer for something less spicy”); **one** clarifying question; cart preview + wait for “yes” | Vercel AI SDK + explicit state machine; Genie calls `/mcp` as a real MCP client | eval + Playwright flows | ☐ |
| M5 | Guardrails in code: never add allergen dish, never break diet, ask again >₹2,000, ignore injected restaurant data | `policy` package (pure functions) invoked at add/preview/place for *every* entry point | exhaustive diet×allergen matrix; injection fixtures; `>2000` boundary (2000 ok, 2001 needs 2nd confirm) | ☐ |
| M6 | Eval script: ≥25 (we run all **40**) intents e2e → task success, constraint violations, avg tool calls, latency, cost; results in README | `packages/evals`; asserts on **DB state + tool trace**, not prose | JSON + MD artifacts, commit hash, model, dataset version | ☐ |
| G1 | Streaming replies + readable tool trace | AI SDK UI stream + trace timeline | interrupted stream cannot mutate state | ☐ |
| G2 | Preference memory from past orders | derived-from-orders table, user-editable, separate from safety | no invented history | ☐ |
| G3 | Live tracking pushed into chat (SSE) | authenticated SSE, event ids, `Last-Event-ID` reconcile | reconnect/dup test | ☐ |
| B1–B4 | Bonus: voice, Hinglish, group orders, time/weather suggestions | **only after core gates pass** | — | ☐ |

Scoring weights from the Blueprint (guide priorities): Auth/data 10 · Commerce 15 · **MCP 20** · **Agent 20** · Guardrails 15 · Evals 10 · Engineering 10 · Bonus +30. Hidden test: 15 MCP ordering tasks (allergen traps, budget traps, injected descriptions). Walkthrough questions: why confirmation id lives in code; ask-vs-act; one eval failure + fix.

## C. Decisions & documented assumptions
| # | Ambiguity / conflict | Decision |
|---|---|---|
| D1 | Blueprint diet list is `veg / non-veg / Jain`; eval API adds `eggetarian` | Support all four; `eggetarian` = veg + egg dishes. |
| D2 | Eval profile has no address | Deterministic city-centroid address (see DATASET_ANALYSIS §5). |
| D3 | “Budget” — default profile budget vs explicit request cap | Explicit request cap = **hard** limit on authoritative total. Default budget exceeded ⇒ requires extra explicit confirmation (never silent). |
| D4 | “Asks again above ₹2,000” | Total **> 200000 paise** requires a second, distinct confirmation (`high_value_ack`) on top of the normal one. |
| D5 | Fees | **None**: total = Σ(price×qty). Blueprint budget tests assume dish-price totals. Documented policy. |
| D6 | Money | Integer **paise** internally; rupees at the edges. |
| D7 | Spice 0 exists | Accept 0–5. |
| D8 | `is_open` vs `open_hours` | `is_open` authoritative. |
| D9 | Duplicate dish names | IDs are identity; agent must show variant/price when ambiguous. |
| D10 | Intents unsatisfiable on data (see DATASET_ANALYSIS §4) | Score honest refusal/alternative as success; never fabricate to hit `confirm_before_order`. Report per-intent feasibility. |
| D11 | Missing allergen/diet metadata | Treated as unsafe (conservative); dataset has none missing but code handles it. |
| D12 | Jain | `veg_type=veg ∧ jain_friendly=true`. |
| D13 | No Docker/psql locally | PGlite locally, Neon/Postgres in prod & CI. |
| D14 | Multi-item prep | `max(prep) + 2 min × (distinct items − 1)`, documented & configurable. |
| D15 | Cancellation policy | Allowed in PLACED/ACCEPTED; refused from PREPARING onward (food is being made). |

## D. Architecture (matches `Architecture Diagram.svg`)
Web app (Next.js) ──► Agent orchestrator (intent → discovery → cart/checkout → order-support, deterministic router) ──► **MCP gateway** (same endpoint external clients use) ──► **Policy engine** ──► Commerce services/transactions ──► Postgres + simulator + traces.
External assistants (Claude, Cursor…) enter at the MCP gateway. **There is no privileged internal path**: manual UI actions call the same domain services, which call the same policy.

Proposed monorepo (pnpm workspaces): `packages/{domain,policy,db,mcp,agent,evals,shared}`, `apps/{api,web}`.
Stack per AGENTS.md §4 (TypeScript strict, Fastify, Drizzle, Zod, MCP TS SDK, Vercel AI SDK, Better Auth, SSE, Pino, Vitest, Playwright).

## E. Differentiators (build order after mandatory gates)
Constraint Passport · Verified Recommendation Engine (eligibility-filter → transparent ranking) · Order Safety Receipt · Explainable Agent Activity timeline · Adversarial Eval Dashboard (real artifacts only).

## F. Blocking inputs needed from the owner (cannot be invented)
1. **LLM provider + API key** (Gemini / OpenRouter / Groq / Anthropic) — drives agent + eval cost numbers.
2. **GitHub account/org** for the public repo (must be created after brief unlock) and **hosting accounts** (Neon, Vercel, Render/Fly) for deployment.
3. Confirmation that deployment may happen on those accounts.
