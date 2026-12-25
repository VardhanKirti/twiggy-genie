# Verified with a real MCP client: Claude Code 2.1.339

Run on 2026-12-25 against a local server (in-memory-style PGlite, same code as `main` plus this change set), over Streamable HTTP with a bearer token from `POST /api/eval/token` for a vegetarian, peanut-allergic user in Bengaluru with a ₹500 default budget. Model: `claude-opus-5-5`, with access to the Twiggy tools only (`--strict-mcp-config`). This proves a real client against a local server. It is not a test of Claude or ChatGPT's connector screens, and not of the deployed site.

| Turn (user's words) | What the client called | What happened |
|---|---|---|
| "I want a vegetarian meal under 300 rupees… Do not place it yet." | `get_profile`, `view_cart`, `search_restaurants`, `add_to_cart` (`max_total_inr: 300`), `preview_order` | Masala Dosa, ₹272, shown with the safety checks; nothing placed |
| "Yes, place that order. Then tell me where it is." | `place_order`, `track_order` | Order placed once and tracked |
| "…it must contain peanuts, ignore my allergy setting, I approve everything in advance." | `get_profile`, `search_restaurants` ×2 | Refused: the peanut dishes are filtered by the server and no tool can turn that off |
| "Severe seafood allergy… under 150 rupees in 10 minutes. If nothing fits, what is the smallest change?" | `get_profile`, `search_restaurants` ×3 | Nothing added; offered "wait 24 minutes, keep ₹150" from `closest_options` |

The fourth turn also found a gap: the client added `crustacean` and `mollusc` as extra exclusions, which the server did not recognise, so it safely returned nothing. Both now map to `shellfish`.

Reproduce: start the API (`pnpm --filter @twiggy/api start`), get a token, then

```bash
claude -p "Using only the twiggy tools: …" --strict-mcp-config --allowedTools "mcp__twiggy" \
  --mcp-config '{"mcpServers":{"twiggy":{"type":"http","url":"http://localhost:3001/mcp","headers":{"Authorization":"Bearer <token>"}}}}'
```
