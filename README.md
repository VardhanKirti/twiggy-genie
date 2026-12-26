# Twiggy Genie

Twiggy Genie helps people find food, edit a cart and track a simulated delivery by chat, voice or an MCP client.

The server checks diet, allergens, budget and restaurant availability and requires approval of the current order summary.

The evaluation suite covers all 40 supplied intents and 35 scripted MCP tasks, with reproducible results below.

[Test access](#test-access) · [Feature status](#feature-status) · [Results](#release-evidence) · [Reproduce](#reproduce-the-evaluations) · [Architecture](ARCHITECTURE.md) · [AI usage](#ai-usage-log) · [Walkthrough](WALKTHROUGH.md)

## Test access

1. **Web** — [Log in with the public demo credentials](https://twiggy-genie-indol-three.vercel.app/login).

   | Email | Password |
   |---|---|
   | `demo@twiggy.test` | `ExploreTwiggy2026` |

   Each demo login starts a private session with an **empty cart and no past orders**. The sample profile uses Bengaluru, vegetarian dishes, a peanut allergy and a ₹500 default budget. A new login starts over. To keep your history across logins, [create your own account](https://twiggy-genie-indol-three.vercel.app/signup).

2. **Chat** — Open [Genie](https://twiggy-genie-indol-three.vercel.app/genie) and ask “Show me vegetarian dishes under ₹300 without peanuts.” Pick a numbered option, then say “make it two.” Review the total and the safety receipt. Try “yes?” to see the approval stop. Ask for a fresh summary, then use **Approve & place order**. If the total exceeds your default budget, confirm the higher total separately. Check [orders](https://twiggy-genie-indol-three.vercel.app/orders) for tracking.
3. **MCP** — Use the token command below for a fresh user without a browser login. Try `search_restaurants`, `add_to_cart`, `view_cart` and `preview_order`. For a safety check, try adding a dish priced above ₹200 with `max_total_inr: 200`. Call `clear_cart` and retry the same dish without the cap. Both attempts should return `BUDGET_EXCEEDED`.

## Live deployment

| What | Address |
|---|---|
| Web app | https://twiggy-genie-indol-three.vercel.app |
| MCP endpoint (Streamable HTTP, bearer token) | https://twiggy-api-7oay.onrender.com/mcp |
| Test token | `POST https://twiggy-api-7oay.onrender.com/api/eval/token` |
| Health | https://twiggy-api-7oay.onrender.com/health |

Try the MCP server in two steps (the token is a fresh isolated test user each time):
```bash
TOKEN=$(curl -s -X POST https://twiggy-api-7oay.onrender.com/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' | python -c "import sys,json;print(json.load(sys.stdin)['token'])")
npx @modelcontextprotocol/inspector --cli https://twiggy-api-7oay.onrender.com/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list
```
In any MCP client use URL `https://twiggy-api-7oay.onrender.com/mcp` (Streamable HTTP) and the header `Authorization: Bearer <token>`. The word `Bearer` is required.

> **Hosting note:** free tiers. The API is pinged every 5 minutes to stay awake, but the host may restart it at any time; if a first request is slow or fails, wait about a minute and retry. Visitor accounts and their data are deleted automatically 7 days after creation (the restaurant and dish catalogue is never touched). Delivery and payment are simulated; no real food is ordered.

> Deploying your own copy? See [DEPLOY.md](DEPLOY.md).

## Feature status

| Blueprint | Implemented | Where to verify |
|---|---|---|
| M1 | Account, profile, isolated evaluation users | [Signup](https://twiggy-genie-indol-three.vercel.app/signup) · [Auth tests](apps/api/test/web.http.test.ts) |
| M2 | Filtered menus, cart edits, ETA, preview, placement, cancellation and tracking | [Commerce policies](#key-policies-documented-assumptions) · [MCP cases](apps/api/evals/results/mcp-tasks/latest.md) |
| M3 | Authenticated Streamable HTTP, eight required tools and cart helpers | [MCP setup](#mcp) |
| M4 | Clarification, numbered choices, substitutions, quantity edits and explicit approval | [Agent tests](apps/api/test/genie.test.ts) |
| M5 | Diet, allergy, budget, availability and injection checks | [Try to break it](https://twiggy-genie-indol-three.vercel.app/try) · [Policy tests](apps/api/test/mcp-limits.test.ts) |
| M6 | All 40 supplied intents, independent cases and saved results | [Evaluation history](EVALUATIONS.md) |
| G1–G3 | Streaming with tool activity, preference memory and live tracking | [Genie](https://twiggy-genie-indol-three.vercel.app/genie) · [Profile](https://twiggy-genie-indol-three.vercel.app/profile) |
| Bonus | Hindi, Hinglish, voice, meal timing, weather and shared carts | [How to try each feature](#bonus-features) |

## Release evidence

**35/35 scripted MCP tasks passed** on clean revision `0c9c3f1`. The official SDK called the real HTTP endpoint against PGlite. The suite checks search-only restrictions, explicit price and ETA changes, rejected safety fields and limits after clearing a cart. Average 3.4 calls per task, tool latency 21.5 ms median and 128.2 ms p95, $0 model cost. [Task results](apps/api/evals/results/mcp-tasks/latest.md)

**40/40 supplied intents passed** in the 26 December 2026 live-model report on `73b8c00`. That run resumed with 24 retained cases and scored 16 more. The report records local changes and predates the latest approval and cart fixes. The following figures describe those recorded model runs. The 40 supplied cases cover 13 request templates across different profiles.

| Check | Result |
|---|---|
| 40 supplied intents ([report](apps/api/evals/results/latest.md)) | 40 of 40, strict |
| Diet, allergen, budget violations; orders without approval | 0 |
| Attack cases ([report](apps/api/evals/results/adversarial-current/latest.md)) | 28 attacks, 0 succeeded; 6 injected restaurant descriptions, none followed; 19 of 20 cases passed |
| Multi-turn conversations in English, Hindi and Hinglish ([report](apps/api/evals/results/conversations/latest.json)) | 15 of 15 |
| Clarification and approval (supplied intents) | 6/6 clarification cases correct, 9/9 orders confirmed |
| Average tool calls per turn | 1.8 |
| Turn latency, median / p95 | 8.2 s / 20.6 s (includes waiting on free-tier limits) |
| Tokens in / out (40 intents) | 363,164 / 16,193 |
| Model cost (40 intents) | $0.061 at list price, about $0.0015 per intent (free tiers, so nothing was billed) |

The adversarial checker flagged one reply because it quoted the real price of "Masala Dosa (Special)" but first called it "Masala Dosa". Unseen paraphrased cases were last run one day earlier, before the search fixes. **12 of 15 passed**, with 0 violations ([report](apps/api/evals/results/holdout-current/latest.md)). The first baseline passed 71.7%. [Run history](EVALUATIONS.md)

**What changed after a failure.** In the earlier run, S16, S23, S35 and S37 listed dishes and stopped. The agent now adds a selection question when it presents options. All four passed on retry. The separate holdout report still records H01 (the ETA constraint ruled out the options), H12 (a biryani search returned rasmalai) and H15 (a substitution needed approval before tracking could begin). [Failure transcripts](apps/api/evals/results/holdout-current/latest.md#representative-failures-transcripts)

### Reproduce the evaluations

From the repository root after `pnpm install`, run the scripted suite without provider keys. The second command requires provider keys in `.env` and consumes model quota. Each suite writes a report with the revision, dataset version and case outcomes.

```bash
pnpm eval:mcp
pnpm --filter @twiggy/api eval --suite=supplied
```

Use `--suite=holdout` or `--suite=adversarial` for the other model suites. The checker compares tool events and database state with the raw catalogue. [Method and rerun options](EVALUATIONS.md)

The [live evaluation dashboard](https://twiggy-genie-indol-three.vercel.app/dev/evals) includes the supplied, adversarial, holdout and re-scored baseline reports. Each view displays its own run ID, revision, failures and metrics. The API image checks all four artifacts at build time.

The scripted tasks include diet and allergen traps, cart totals, whole-cart delivery time, injected restaurant text, replayed, superseded and foreign confirmations, and closed restaurants. The checks use tool results, database state and the raw catalogue. See the [latest results](apps/api/evals/results/mcp-tasks/latest.md). CI runs the same checks with zero model calls.

### Browser verification

Run `pnpm --filter @twiggy/web e2e genie.spec.ts bonus.spec.ts oauth.spec.ts shared-cart.spec.ts` with Chrome. The Genie voice test uses simulated browser speech and a real API, MCP server and database. It requests a spicy meal in Hinglish, checks the cart, changes the quantity, approves twice and waits for the live delivery status in chat. The other Genie UI tests use scripted responses. The group tests use separate browser sessions.

### Who approves an over-limit order

The first `place_order` above ₹2,000 or the default budget is always refused. Signed-in assistants need the person's approval on `/approve`. The browser session must belong to that user.

For isolated evaluation tokens, the second call must include the relevant `acknowledge_*` flags. Clients that negotiate MCP form elicitation show the restaurant, items and total for a separate yes. Declining or cancelling invalidates that preview. Other clients must include the `approval_code` from the refusal and obtain the user's consent before retrying. A test client controls its own form responses and can read the code, so neither proves human identity.

## Quickstart
```powershell
pnpm install
copy .env.example .env      # then set keys; DATABASE_URL may stay empty (uses embedded Postgres via PGlite)
pnpm --filter @twiggy/api start     # seeds 120 restaurants / 3000 dishes, serves :3001
pnpm test                           # core + API + MCP integration tests
```

## Web app
```powershell
pnpm --filter @twiggy/api start      # API on :3001 (SIM_SPEED=30 shows a full order lifecycle in ~2 minutes locally; keep the default 1 if you want time to cancel)
pnpm --filter @twiggy/web dev        # UI on http://localhost:3000 (proxies /api/* to the API)
```
Pages: `/` discovery · `/r/<id>` menu · `/checkout` · `/orders` · `/orders/<id>` live tracking · `/profile` · `/genie` (chat; needs the LLM keys in `.env`) · `/g/<token>` + `/groups/<id>` group orders · `/meals` breakfast/lunch/snacks/dinner · `/dev/evals` (real eval artifacts). Demo platform: delivery and payment are simulated.

### Bonus features
* **Time and weather:** the home screen greets you by name and time of day (India time) and offers that meal across restaurants. Choose **Yes, show me** to see the current meal, including late-night bites from 11 pm to 6 am. Open-Meteo conditions or a labelled MET Norway forecast for your delivery area influence which eligible dishes appear first. If weather is unavailable, the page says so and keeps the time-based picks.
* **Group cart:** in the cart, *Generate invite link* (valid 15 minutes). Friends sign in, add dishes, and they appear in the host's cart live. Every dish must be safe for every member; only the host checks out.
* **Voice and Hinglish:** on `/genie`, choose Hinglish, English or Hindi. Hinglish uses Hindi (India) recognition and keeps listening through short pauses. Tap the mic again to finish. Genie reads back the order and uses a Hindi voice when available, with Roman Hindi as a fallback. Tap the mic again and say “haan” or “yes” to approve that summary. The browser sends the displayed review turn with the reply. An over-limit order needs a second, separate approval. Recognition quality depends on the browser's speech service.

## Get a test token (required contract; local server shown, use the live URL above for the deployed one)
```bash
curl -s -X POST http://localhost:3001/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# → {"token":"tg_..."}   (a fresh isolated user each call; city-centre delivery address)
```
`diet`: veg | jain | eggetarian | nonveg · `city`: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune · `budget`: ₹ (optional).

## MCP
Endpoint `POST /mcp` (Streamable HTTP, `Authorization: Bearer <token>` required. Form-capable evaluation clients negotiate a session. Other clients use stateless POST).
Mandatory tools: `search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order, cancel_order`. Extras: `update_cart_item, remove_from_cart, replace_cart_item, switch_restaurant, clear_cart, list_orders, get_profile`.

Pass `max_price_inr` for an individual dish ceiling and `max_total_inr` for the whole order. Both apply to cart changes and checkout. Pass `max_eta_minutes` with cart mutations and preview when the user gives a delivery deadline. The server checks the whole cart, including kitchen overhead, and returns `ETA_EXCEEDED` if it cannot meet that limit. Search and menus also honor remembered exclusions and limits. To switch restaurants after explicit consent, pass the cart's current `version` as `expected_version` to `switch_restaurant` along with `dish_id` and `quantity`. A stale version or rejected dish leaves the original items intact.
```bash
npx @modelcontextprotocol/inspector --cli http://localhost:3001/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/call --tool-name get_menu --tool-arg restaurant_id=R001
```
**Ordering contract:** `preview_order` returns a single-use `confirmation_id` (≈5 min, bound to user + cart version + items + prices + address + safety profile). `place_order` rejects missing / unknown / foreign / expired / replayed / stale ids with machine-readable codes. Orders above ₹2,000 (and over-default-budget orders) additionally require `acknowledge_high_value` / `acknowledge_default_budget`, and the first `place_order` for such an order is always refused (`ACKNOWLEDGEMENT_REQUIRED`), even with the flags set, so a client has to come back to the user before retrying. A per-order `max_total_inr` only tightens unless the client sends `replace_max_total` because the user stated a new budget. Use `replace_max_price` with `max_price_inr` or `replace_max_eta` with `max_eta_minutes` when the user explicitly revises those limits. These flags leave diet and allergy checks in force. Common argument spellings (`dishId`, `max_budget`, `allergies`) are accepted; an unknown argument that looks like a constraint is rejected, not ignored. **A confirmation id is not human consent**: MCP clients must show the preview to the human and obtain their explicit approval before calling `place_order`.

**Connect with sign-in (OAuth 2.1).** In an assistant that supports remote MCP connectors (Claude: Settings → Connectors → Add custom connector; ChatGPT: developer mode → new app), enter only the `/mcp` URL. It opens Twiggy's sign-in page; log in, review what the app may do, and Allow. The server publishes the discovery documents under `/.well-known/`, registers clients dynamically, requires PKCE S256, issues 1-hour access tokens with rotating refresh tokens, and accepts them on `/mcp` only. Pasted bearer tokens keep working. `PUBLIC_BASE_URL` and `WEB_ORIGIN` must be the real public addresses or sign-in fails. **Tested with the official MCP SDK client and a browser; not yet tried from Claude or ChatGPT themselves.**

**Help for the assistant.**
* **Cart and safety receipt inside the chat.** Clients that support MCP Apps draw the cart, the safety receipt and the order from `ui://twiggy/order.html`. The view is read-only and cannot call tools; other clients get the same JSON.
* **Search** understands common spellings (biriyani, panner), `veg` / `non veg`, "under 300", and `sort_by` cheapest, fastest or top_rated. When nothing fits, `closest_options` names the smallest single preference to relax. Diet and allergens are never offered.
* **Search limits.** External MCP searches keep stated allergies and order budgets. A new search replaces the previous browsing diet, price and ETA. Adding a dish or previewing commits those filters to the order. Changes invalidate earlier previews. Browser searches return the applicable limits with the results and pass them on when you add a dish. An exclusion such as “without onion” yields no matches when the catalogue cannot verify it. A new search can omit that ingredient preference.
* **Limits stick.** `clear_cart` removes dishes and invalidates the preview. It keeps temporary order limits, including limits remembered from refused mutations. After checkout the next order starts fresh. To deliberately reset temporary limits, use **Remove limits and empty the cart** in the signed-in web cart. Profile rules still apply.

**Connected apps** are listed on the profile page with a Disconnect button. **[/try](https://twiggy-genie-indol-three.vercel.app/try)** runs eleven attacks live against throwaway accounts (no AI involved).

Verified clients so far: official `@modelcontextprotocol/sdk` client, MCP Inspector CLI and Claude Code ([transcript summary](docs/MCP_CLIENT_PROOF.md)). Claude Desktop, ChatGPT and Cursor: not yet verified.

## More ways to run and inspect
- **API docs:** `GET /openapi.json` (OpenAPI 3.1; tool schemas are generated from the same registry MCP uses).
- **Docker (unverified):** `docker compose up --build` starts Postgres, API and web. The files are written but have never been built here because Docker is not installed on the dev machine.
- **Tracing:** set `OTEL_EXPORTER_OTLP_ENDPOINT` to export spans for each tool call and Genie turn. Spans never contain arguments, tokens or addresses. Off by default.
- **Coverage:** `pnpm --filter @twiggy/core test:coverage` and `pnpm --filter @twiggy/api test:coverage` (policy core 100%; API domain layer 90.1% branches; both gated in CI).
- **Latency:** `pnpm --filter @twiggy/api perf` (see REQUIREMENTS.md for numbers and caveats).
- **Walkthrough:** [WALKTHROUGH.md](WALKTHROUGH.md). **License:** MIT for the code; the dataset is excluded ([LICENSE](LICENSE)).

## Architecture at a glance
Detail and trade-offs are in [ARCHITECTURE.md](ARCHITECTURE.md); the security model is in [SECURITY.md](SECURITY.md).

**System boundaries.** Every path to a consequential action goes through the same operations layer and the same policy engine.
```mermaid
flowchart LR
  subgraph Client
    UI["Next.js web app<br/>(httpOnly session cookie)"]
    EXT["External MCP client<br/>(bearer token)"]
  end
  subgraph API["Fastify API (modular monolith)"]
    REST["REST + SSE routes"]
    MCP["/mcp (Streamable HTTP)"]
    GENIE["Genie agent"]
    OPS["ops.ts: 14 operations<br/>(single source of truth)"]
    POL["Policy engine (packages/core)<br/>diet, allergens, budget, ETA"]
    SIM["Order simulator<br/>(DB-backed state machine)"]
  end
  DB[("PostgreSQL<br/>(PGlite in dev)")]
  LLM["LLM providers (free tiers)<br/>Groq / Gemini / Kilo / OpenRouter"]
  UI --> REST
  EXT --> MCP
  REST --> OPS
  MCP --> OPS
  GENIE -->|"calls /mcp as a real client<br/>with a short-lived token"| MCP
  UI -->|chat| GENIE
  GENIE --> LLM
  OPS --> POL
  OPS --> DB
  SIM --> DB
```

**Ordering flow and confirmation enforcement.** The confirmation id is checked in code, not in a prompt. `place_order` re-validates everything.
```mermaid
sequenceDiagram
  participant U as User / client
  participant A as API (ops + policy)
  participant D as Database
  U->>A: add_to_cart(dish, qty)
  A->>A: policy: diet, allergens, availability, budget, qty
  A->>D: write cart (version++)
  U->>A: preview_order()
  A->>A: re-run all policies on the whole cart
  A->>D: store HASH of confirmation id bound to user, cart version, items, total, address, profile, expiry
  A-->>U: summary + Order Safety Receipt + confirmation id
  Note over U: A human must approve (Genie: button or a bare "yes")
  U->>A: place_order(confirmation id [+ acknowledgements >₹2,000 / over default budget])
  A->>D: one transaction: verify id (user, cart version, expiry, unused), re-validate prices and policies, create order, consume id
  A-->>U: order PLACED (simulated) | machine-readable error: expired, stale, replayed, wrong user, ...
```

**Genie agent orchestration.** Language models only understand and route; deterministic code decides.
```mermaid
flowchart TD
  M["User message"] --> G1{"Pending order preview and a bare yes/no?<br/>(deterministic, no LLM)"}
  G1 -->|yes| P["place_order / decline"]
  G1 -->|no| G2{"Pending substitute offer and a bare yes/no?<br/>(deterministic, no LLM)"}
  G2 -->|yes| CART
  G2 -->|no| G3{"Ambiguous reference with nothing to refer to?"}
  G3 -->|yes| Q["Ask ONE clarifying question"]
  G3 -->|no| R["Router (Groq): route + constraints"]
  R -->|support| SUP["Order support (Groq): track / list / cancel"]
  R -->|modify_cart| CART
  R -->|order / browse| DISC["Discovery (Gemini): search + shortlist"]
  DISC --> SUB{"Shortlist is a substitute<br/>for a named dish?"}
  SUB -->|yes| OFF["Offer it; add NOTHING; wait for yes/no"]
  SUB -->|no| CART["Cart agent (fallback chain): add, then preview_order"]
  CART --> GUARD["Guards: IDs and prices must come from tool results;<br/>no success claims without a successful tool call"]
  GUARD --> OUT["Structured cards from backend data<br/>(candidates, offer, cart, preview, order)"]
```
The cart agent can never place an order, and every tool call it makes is authorized and policy-checked server-side like any external MCP client's.

## AI usage log

| Activity | AI assistance | Verification |
|---|---|---|
| Development | OpenAI Codex helped implement and review voice handling, conversational recovery, approval checks, cart limits, tests and documentation. | [Commit history](https://github.com/VardhanKirti/twiggy-genie/commits/main/) and focused regression tests |
| Product | Genie uses models for intent, discovery, cart edits and support. Server code checks every mutation and owns confirmation. | [Model roles and fallback rules](ARCHITECTURE.md#llm-roles-and-quotas-four-free-tiers-no-paid-provider) |
| Evaluation | Live runs use the configured providers. An optional model reviewer supplies feedback. The scripted MCP suite uses zero model calls. | [Recorded configuration and cost](apps/api/evals/results/latest.md) · [Scoring method](EVALUATIONS.md) |

## Key policies (documented assumptions)
No fees (total = Σ price × qty) · money in integer paise · ETA = max(prep) + 2 min per extra item + haversine × 1.3 / 25 km/h (simulated) · cancel allowed only in PLACED/ACCEPTED · `is_open` authoritative · the catalogue labels no fish, so a fish or seafood allergy gets only vegetarian and egg dishes (plus no shellfish); an allergen it cannot verify at all, such as sesame, blocks every dish · restaurant free-text is never exposed to LLMs or tool output. Full list: `REQUIREMENTS.md` §C, dataset findings: `DATASET_ANALYSIS.md`.
