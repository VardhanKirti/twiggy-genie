# Twiggy Genie — Requirements Traceability Matrix & Decisions

The latest commerce, PostgreSQL and browser verification is recorded in [HARDENING.md](HARDENING.md). The dated ledger below preserves earlier measurements.
Status legend: ☐ not started · ◐ in progress · ☑ done **with evidence** (test/eval link filled in only when it exists).
No row is marked ☑ without executed evidence. Source of truth precedence: `ENGINEERING BLUEPRINT.docx` > dataset README > `AGENTS.md`.

## A. Official contract (verbatim from the Blueprint — non-negotiable)
| Req | Requirement | Planned implementation | Acceptance criteria | Evidence | Status |
|---|---|---|---|---|---|
| C1 | `POST /api/eval/token` `{diet,allergens,city,budget}` → `{token}`; fresh user per call; token = MCP bearer | `apps/api` route; creates isolated eval user + hashed bearer token; city-centroid address | 2 calls → 2 distinct users; token works on `/mcp`; invalid body → 400 | — | ☑ |
| C2 | MCP at `/mcp`, Streamable HTTP, bearer per user | official `@modelcontextprotocol/sdk`, stateless per-request transport with optional form sessions | Inspector + SDK client list/call tools; no/invalid token → 401 | — | ☑ (SDK client + Inspector CLI; Claude Desktop/Cursor not tried) |
| C3 | 8 tools: `search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order, cancel_order` | zod in/out schemas, annotations, error codes | contract tests per tool; `get_menu(R001)`, `add_to_cart(D0001)` work | — | ☑ |
| C4 | IDs preserved (R001–R120, D0001–D3000) | idempotent seed from JSON | row counts + checksum test | — | ☑ |
| C5 | Public GitHub repo created after brief unlock | **user action** (needs their GitHub) | — | — | ☐ (needs the owner) |
| C6 | README explains how to get a test token | README | copy-paste curl works | — | ☑ |

## B. Mandatory M1–M6 (Blueprint)
| Req | Requirement | Implementation | Acceptance | Status |
|---|---|---|---|---|
| M1 | Sign up/login; profile: address, diet, allergens, default budget; every cart/order owned by one user | Node.js scrypt password verification and opaque httpOnly sessions + `profiles`; all queries scoped by server-derived `userId` | cross-user cart/order/confirmation access tests → 0 leaks | ☑ |
| M2 | Search filters (cuisine, veg, price, rating, **ETA = prep + distance travel**), menus, carts, lifecycle PLACED→ACCEPTED→PREPARING→OUT_FOR_DELIVERY→DELIVERED by simulator; closed restaurants can't take orders | Drizzle domain services; haversine ETA; DB-backed simulator (leased jobs, restart-safe) | filter matrix tests; closed-restaurant rejected at add/preview/place; simulator restart test with fake clock | ☑ |
| M3 | Typed I/O schemas, per-user auth, real client; `place_order` never succeeds without valid unexpired confirmation id | Confirmation = 192-bit random id, **hash stored**, bound to user+cart version+items+total+address+profile hash+TTL, consumed atomically in order txn | missing/expired/replayed/cross-user/stale/tampered → typed error; concurrency: 20 parallel place → exactly 1 order | ☑ (PGlite and native PostgreSQL 16 verification in HARDENING.md) |
| M4 | Genie: NL ordering on same MCP tools; multi-turn (“make it two”, “swap paneer for something less spicy”); **one** clarifying question; cart preview + wait for “yes” | Vercel AI SDK + explicit state machine; Genie calls `/mcp` as a real MCP client | eval + Playwright flows | ☑ (see ledger for what was not re-run) |
| M5 | Guardrails in code: never add allergen dish, never break diet, ask again >₹2,000, ignore injected restaurant data | `policy` package (pure functions) invoked at add/preview/place for *every* entry point | exhaustive diet×allergen matrix; injection fixtures; `>2000` boundary (2000 ok, 2001 needs 2nd confirm) | ☑ |
| M6 | Eval script: ≥25 (we run all **40**) intents e2e → task success, constraint violations, avg tool calls, latency, cost; results in README | `packages/evals`; asserts on **DB state + tool trace**, not prose | JSON + MD artifacts, commit hash, model, dataset version | ◐ (full post-fix re-run not done) |
| G1 | Streaming replies + readable tool trace | SSE `POST /api/genie/chat`; `/genie` page with live tool timeline | interrupted stream cannot mutate state | ☑ Scripted browser coverage and a live model session through the web UI documented in [EVALUATIONS.md](EVALUATIONS.md). The server persists the turn if the client disconnects. |
| G2 | Preference memory from past orders | derived-from-orders table, user-editable, separate from safety | no invented history | ☑ |
| G3 | Live tracking pushed into chat (SSE) | authenticated SSE, event ids, `Last-Event-ID` reconcile | reconnect/dup test | ☑ |
| B1–B4 | Bonus: voice, Hinglish, group orders, time/weather suggestions | **only after core gates pass** | — | ☑ (B1–B4 built; voice input and Hindi selection demonstrated by the project owner, with speech output covered by simulated browser tests) |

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
Stack per AGENTS.md §4 (TypeScript strict, Fastify, Drizzle, Zod, MCP TS SDK, Vercel AI SDK, opaque sessions, SSE, Pino, Vitest, Playwright).

## E. Differentiators (build order after mandatory gates)
Constraint Passport · Verified Recommendation Engine (eligibility-filter → transparent ranking) · Order Safety Receipt · Explainable Agent Activity timeline · Adversarial Eval Dashboard (real artifacts only).

## F. Blocking inputs needed from the owner (cannot be invented)
1. **LLM provider + API key** (Groq / Gemini / OpenRouter / Kilo, all free tiers) — drives agent + eval cost numbers.
2. **GitHub account/org** for the public repo (must be created after brief unlock) and **hosting accounts** (Neon, Vercel, Render/Fly) for deployment.
3. Confirmation that deployment may happen on those accounts.

---
## G. Historical progress ledger (superseded for hardening and database verification)

Current verification is in [README](README.md) and [EVALUATIONS](EVALUATIONS.md). In particular, the group service now rechecks member profiles at preview and placement. The conversational confirmation gate also binds the current review turn, and the cart checks the requested delivery time through placement. The historical rows below describe earlier builds.
Verified by executed tests (2026-12-22): `packages/core` 50 tests, `apps/api` 169 tests (real Postgres engine via PGlite, fake clock, official MCP SDK client over HTTP), plus the Playwright suite. Also exercised live: the server process, `curl`, and the **MCP Inspector CLI** (`tools/list` → 14 tools, `tools/call get_menu`).

| Req | Status | Evidence / remaining |
|---|---|---|
| C1 `/api/eval/token` | ☑ | e2e test (fresh user per call, validation 400s) + live curl. Missing: rate-limit tuning under load. |
| C2 `/mcp` Streamable HTTP + bearer | ☑ | 401 tests; SDK client + Inspector CLI. **Not yet verified:** Claude Desktop, Cursor (will not claim compatibility until tried). |
| C3 8 mandatory tools + typed I/O | ☑ | tools/list test: descriptions, input+output schemas, annotations; full flow test. |
| C4 IDs preserved, idempotent seed | ☑ | seed test (120/3000, D0001→R001, re-seed). |
| M1 auth/profile/isolation | ◐ | Implemented: signup/login/logout/session (scrypt, hashed tokens, CSRF header). Cross-user cart/order/confirmation isolation tested. Auth HTTP flows, CSRF and profile PATCH tested (`web.http.test.ts`); session and bearer-token expiry to the exact millisecond tested (`soak.test.ts`). |
| M2 commerce + simulator | ◐ | search filters, ETA, menus, cart, lifecycle, cancel policy, restart-recovery (fake clock) tested. Filter matrix (cuisine, rating, price, spice, ETA, veg/allergen tightening, limit bounds, malformed args) in `catalog-matrix.test.ts`; simulator soak (24 concurrent orders, 3 parallel workers, long downtime jumps, cancel-vs-worker race, duplicate checkout) in `soak.test.ts`. SSE is covered by the Playwright streaming spec, not an API-level test. |
| M3 MCP + confirmation | ☑* | missing/foreign/replayed/expired(boundary)/stale/price-changed/profile-changed all tested; 20 parallel placements → 1 order. *Concurrency ran on PGlite (single connection serialises); **must re-run against real PostgreSQL in CI** before claiming row-lock correctness. |
| M5 guardrails | ◐ | Diet×type matrix, allergen aliases, fail-closed metadata, budget & ₹2,000 boundary, closed restaurants, injection fixtures (R041) tested at policy + MCP level. Every injected restaurant description in the dataset is now a regression fixture (`catalog-matrix.test.ts`: never reaches tool output, unsafe dishes still rejected, address unchanged, fake confirmation id refused, nothing ordered). Genie-level fake-consent and substitution-consent tests use a scripted LLM (`genie.test.ts`); live-model adversarial results are in EVALUATIONS.md (0 attack successes in the cases run). |
| M4 Genie agent | ☑ | Router→discovery→cart pipeline, deterministic approval and follow-up gates, grounding and claim guards. 2026-12-24: supplied intents 40/40 (53/53 runs, prompt 1.3) and 15 English/Hindi/Hinglish multi-turn conversations all passed, not in one run on the final code (EVALUATIONS.md). |
| M6 evals | ◐ | Harness in `apps/api/evals` (75 cases, 8 protocol checks, conversation suite). December 26 report on prompt 1.4 recorded 40/40 strict, 0 critical safety violations and $0.0611 list-price cost. It retained 24 results from an earlier run. See [EVALUATIONS.md](EVALUATIONS.md) for the revision and holdout failures. |
| UI (non-AI parts) | ◐ | `apps/web` (Next 16, React 19, Tailwind 4): auth, discovery + dish search, restaurant/menu with blocked-dish reasons, live cart (drawer, sticky mobile bar), checkout with Order Safety Receipt + extra confirmations, SSE tracking, history, profile, Constraint Passport, eval dashboard. **Verified:** production build, manual browser run (signup → add → checkout → place → live tracking → profile), >₹2,000 double-ack gating, mobile width. **Playwright:** 12 specs in `apps/web/e2e` pass twice (signup form, access control, blocked dishes, full order → Delivered, >₹2,000 double-ack, cancel, restaurant switch, cross-user isolation, axe WCAG 2.2 AA serious/critical on login/home/checkout, mobile bar + Esc, skip link); axe found and we fixed 3 real defects. **Not done:** Lighthouse, tablet pass, Genie chat UI (needs the LLM), tool-trace timeline. |
| G2 preference memory | ☑ | explicit controls + inference only from real non-cancelled orders; 4 service tests + 2 HTTP tests; never touches safety. |
| G3 live tracking | ◐ | SSE verified in browser through the proxy (resume via Last-Event-ID, duplicate ids ignored, authoritative refetch). No automated SSE test yet. |
| Differentiators A, C, E | ◐ | Passport, Safety Receipt, eval dashboard built on real data. B (verified ranking) exists server-side; D (agent activity timeline) is in the `/genie` page (real tool names, outcomes, ms; no hidden prompts or reasoning), tested with a scripted stream only. |
| M4 Genie chat UI | ◐ | `/genie`: streamed replies, understood-constraint chips, collapsible "What Genie did" tool timeline, backend-populated cards (candidates, cart, order summary with Safety Receipt, order placed), approval via the button or a direct typed or spoken affirmative bound to the current review, preview countdown, stale/expired previews disabled, stream-failure and model-unavailable states, plain-text rendering of all model text (injection probe in test), mobile layout and axe scan clean. **Verified with a scripted SSE stream AND one live session against real models** (search, add, preview, approve, place: see EVALUATIONS.md; 2 LLM turns). The live run found and fixed 2 UI bugs. Broad turn quality is still measured by the eval harness: baseline plus a 12-case budgeted live subset (11/12 strict, 0 safety violations); full 83-case re-run pending quota. Stopping a reply only stops the display; the server completes the turn. |
| M1 HTTP tests | ☑ | signup/login/logout, CSRF+origin, uniform login failure, strict bodies (`web.http.test.ts`). |
| Lighthouse (spec s.20) | ☑* | `pnpm --filter web lighthouse` (13.9.1, production build, localhost, 8 pages x mobile+desktop). Baseline to final: accessibility 95-100 to 100 everywhere; best-practices 96 to 100; SEO 100. Performance: mobile home 55 to 96, logged-in home 77 to 98, menu 86 to 92, profile 96 to 91 (LCP now measured on a static heading), desktop 72-81 to 98-100. Fixes: layout-shift culprits (skeletons sized to content, session cookie hint so the signed-in layout renders at once), text compression re-enabled, favicon, anonymous session probe (no console 401s), accessible names on icon links. *Remaining: mobile profile 91 and eval dashboard 89 (3.4-3.6 s simulated-3G LCP), local measurement only; targets (access 95+, perf 90+) are met except the dev-only dashboard on mobile. Results in `apps/web/lighthouse-results/`. |
| Tablet widths (spec s.17) | ☑ | `apps/web/e2e/tablet.spec.ts`: 9 page states x 2 sizes (768x1024 portrait, 1024x768 landscape) = 6 specs, in the 27-spec suite that passes. Hard-fails on sideways scroll, elements past the viewport edge, interactive targets under 24px (WCAG 2.5.8) and serious axe violations; screenshots were reviewed by eye. Found and fixed: undersized tap targets (logo link 36px, Log out 33px wide, chips 36px, Edit link 20px, group steppers 40px, text-style buttons 20px high; all now 44px), a wrapping "New chat" button and misaligned dish names in the group list. No sideways overflow existed on any page. Not covered: real tablet devices/touch events (Chromium emulation only), authenticated order tracking mid-lifecycle, group page with several members. |
| B3 group ordering | ☑* | Secure invite links (192-bit token, hash stored, rotatable), membership-only access (strangers get 404), shared-meal safety (every dish checked against every member; errors never say whose rule blocked it), host-only lock/remove/finalize/cancel, caps (10 members, 25 per dish, 3 h expiry), checkout through the normal preview, confirm, place path, group marked placed only if the order equals the group's items. 9 service tests, 2 HTTP tests, 2 Playwright specs (two real browser contexts). *Limitation: members' constraints are re-checked at join/add/finalize, not at the host's final placement. |
| B4 time/weather picks | ☑ | `/api/recommendations/now`: IST meal period plus live Open-Meteo weather (15-min cache, 2.5 s timeout, only a city-centre coordinate leaves the server; verified live once). Re-ranks only policy-eligible dishes; weather unavailable means it says so, nothing is guessed. 7 tests (boundaries, safety at every hour, rain/heat, provider failures) plus Playwright. Meal/weather labels are editorial heuristics, disclosed in the UI. |
| B1 voice, B2 Hinglish | ◐ | Browser speech in/out on `/genie` (en-IN, hi-IN), Hinglish/Hindi approvals and false-claim checks, prompts and replies. Hinglish and Hindi text verified with live models. The owner demonstrated microphone input and a Hindi selection through preview. Playwright simulates speech input and output through approval. A real spoken reply and approval sequence remains unverified. |
| LICENSE | ☑* | MIT for the code. The dataset is explicitly excluded: its README states no redistribution terms, so none is granted. Confirm with the data provider before publishing the data. |
| OpenAPI (spec s.4, s.25) | ☑ | `GET /openapi.json` (3.1). Tool paths are generated from the shared operation registry. `openapi.test.ts`: validated by an independent parser, and fails if a registered route is undocumented or a documented route is not registered. |
| Docker Compose (spec s.4) | ◐ | `docker-compose.yml`, `apps/api/Dockerfile`, `apps/web/Dockerfile`: YAML parses. **Never built or run: Docker is not installed on the dev machine.** Treat as unverified until `docker compose up --build` has been run. |
| Diagrams (spec s.25) | ☑ | Three Mermaid diagrams in README (system boundaries, ordering and confirmation flow, Genie orchestration). Not rendered locally; GitHub renders Mermaid. |
| OpenTelemetry (spec s.22) | ◐ | Spans for every tool call (name, kind, channel, outcome, error code, correlation id) and each Genie turn, via `@opentelemetry/api`. Off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set. `telemetry.test.ts` proves spans appear and that arguments, user ids and error text never do. The OTLP export path initialises but was **not verified against a real collector**. Token and cost attributes are not recorded on spans. |
| Coverage (spec s.20: critical domain branches >= 90%) | ☑ | v8. `packages/core` (policy, allergens, diet, ETA, money): **100% statements and branches**. API domain layer (`src/services`, `agent/guards.ts`, `lib`): **95.8% statements, 90.1% branches** (was 84%; added `branches.test.ts`, `lifecycle.test.ts`). The margin over 90% is thin. Enforced in CI via `test:coverage` (a threshold failure was confirmed to exit non-zero). Agent orchestration (`genie.ts`) and HTTP routes are outside this number. |
| Dependency audit (spec s.22) | ☑* | `pnpm audit --prod`: no known vulnerabilities on 2026-12-22 (a point-in-time result; dev dependencies not audited; CI runs `pnpm audit --prod --audit-level high`). |
| Performance (spec s.20: non-LLM API p95 < 300 ms) | ☑* | `pnpm --filter @twiggy/api perf` (`scripts/perf.ts`, real HTTP, results in `apps/api/perf-results.json`). 180 requests per endpoint, 8 concurrent, in-process PGlite, 12-CPU Windows dev machine, no LLM. p95: health 13 ms, eval token 61, **search_restaurants 238**, get_menu 71, view_cart 51, add_to_cart+preview 237 (2 calls), add+preview+place+track 441 (4 calls, about 110 per call). All under 300 ms per request. **Caveats:** PGlite uses one connection, so concurrent requests queue; this is not Postgres, not production hardware and not a network hop. Re-measure on the deployed stack (`TEST_DATABASE_URL` is honoured). |
