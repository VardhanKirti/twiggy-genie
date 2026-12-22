# Twiggy Genie

MCP-powered, agentic food ordering for Indian cities. **Status: backend + MCP complete and tested; agent (Genie), web UI and evals are in progress** — see `REQUIREMENTS.md` §G for the evidence-based ledger. All delivery and payment behaviour is **simulated**.

## Quickstart
```powershell
pnpm install
copy .env.example .env      # then set keys; DATABASE_URL may stay empty (uses embedded Postgres via PGlite)
pnpm --filter @twiggy/api start     # seeds 120 restaurants / 3000 dishes, serves :3001
pnpm test                           # core + API + MCP integration tests
```

## Web app
```powershell
pnpm --filter @twiggy/api start      # API on :3001 (set SIM_SPEED=30 to watch a full order lifecycle in ~2 minutes)
pnpm --filter @twiggy/web dev        # UI on http://localhost:3000 (proxies /api/* to the API)
```
Pages: `/` discovery · `/r/<id>` menu · `/checkout` · `/orders` · `/orders/<id>` live tracking · `/profile` · `/genie` (chat; needs the LLM keys in `.env`) · `/g/<token>` + `/groups/<id>` group orders · `/dev/evals` (real eval artifacts). Demo platform: delivery and payment are simulated.

## Get a test token (required contract)
```bash
curl -s -X POST http://localhost:3001/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# → {"token":"tg_..."}   (a fresh isolated user each call; city-centre delivery address)
```
`diet`: veg | jain | eggetarian | nonveg · `city`: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune · `budget`: ₹ (optional).

## MCP
Endpoint `POST /mcp` (stateless Streamable HTTP, `Authorization: Bearer <token>` required; GET/DELETE → 405).
Mandatory tools: `search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order, cancel_order`. Extras: `update_cart_item, remove_from_cart, replace_cart_item, clear_cart, list_orders, get_profile`.
```bash
npx @modelcontextprotocol/inspector --cli http://localhost:3001/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/call --tool-name get_menu --tool-arg restaurant_id=R001
```
**Ordering contract:** `preview_order` returns a single-use `confirmation_id` (≈5 min, bound to user + cart version + items + prices + address + safety profile). `place_order` rejects missing / unknown / foreign / expired / replayed / stale ids with machine-readable codes. Orders above ₹2,000 (and over-default-budget orders) additionally require `acknowledge_high_value` / `acknowledge_default_budget`. **A confirmation id is not human consent**: MCP clients must show the preview to the human and obtain their explicit approval before calling `place_order`.

Verified clients so far: official `@modelcontextprotocol/sdk` client and MCP Inspector CLI. Claude Desktop / Cursor: not yet verified.

## Key policies (documented assumptions)
No fees (total = Σ price × qty) · money in integer paise · ETA = max(prep) + 2 min per extra item + haversine × 1.3 / 25 km/h (simulated) · cancel allowed only in PLACED/ACCEPTED · `is_open` authoritative · restaurant free-text is never exposed to LLMs or tool output. Full list: `REQUIREMENTS.md` §C, dataset findings: `DATASET_ANALYSIS.md`.
