# Security

Twiggy Genie is a **demo platform**: delivery and payment are simulated, and no real orders are placed.
It is nevertheless built so that the guarantees below hold *independently of the language model*.

## Threat model in one paragraph
The LLM, every catalogue text field (restaurant descriptions contain real prompt-injection payloads, see `DATASET_ANALYSIS.md`) and every
external MCP client are **untrusted**. The only trusted components are the authenticated server context and the deterministic policy engine.

## Guarantees and where they live
| Guarantee | Enforced in | Tests |
|---|---|---|
| Identity comes only from the bearer token or session cookie, never from a body/argument/LLM | `http/app.ts#authenticate`, `mcp/server.ts` | `commerce`, `mcp.e2e`, `web.http` |
| Diet and allergen rules apply at cart mutation, preview **and** placement; fail-closed on missing/unknown metadata | `packages/core/policy.ts` | `policy` matrix, `commerce` |
| `place_order` needs a valid, unexpired, single-use `cnf_…` id bound to user, cart version, items, total, address and profile; only its hash is stored | `services/checkout.ts` | missing/foreign/replayed/expired/stale/price-changed cases, 20 parallel placements → 1 order |
| Extra acknowledgement above ₹2,000 and when exceeding the default budget | `services/checkout.ts` | boundary tests |
| Cross-user cart/order/confirmation isolation (404, never 403, so existence is not leaked) | `services/*` | `commerce`, eval protocol checks X01–X08 |
| Browser session writes need `X-Twiggy-CSRF: 1` **and** a matching `Origin`; cookie is httpOnly + SameSite=Lax (+Secure in production) | `http/app.ts` | `web.http` |
| Passwords hashed with scrypt; login does not reveal whether an email exists | `services/auth.ts` | `web.http` |
| Untrusted descriptions are escaped by React, never injected as HTML; descriptions that look like instructions are flagged and not rendered | `lib/injection.ts`, web UI | `injection`, eval A06-A11 |
| Genie cannot place orders itself: approval is a deterministic gate on a pure "yes" against a live preview, and the confirmation id never enters the model context | `agent/genie.ts` | `genie.test.ts`, eval adversarial suite |
| Group invite links are 192-bit tokens stored only as SHA-256 and rotatable; non-members get 404 for everything; the pre-join preview reveals no host address or profile | `services/groups.ts` | `groups.test.ts`, Playwright |
| Group shared-meal rule: each dish is checked against every member's own diet and allergens at add, join and finalize; errors never reveal whose constraint blocked it | `services/groups.ts` | `groups.test.ts` |
| Genie chat renders every model/tool string as plain text (no HTML/Markdown injection); cards come from backend events, not from prose; the client sends only `{message}` or `{action}` plus its own conversation id (identity is the session cookie, never a field) | `app/genie`, `components/genie`, `/api/genie/chat` | `e2e/genie.spec.ts` (scripted stream) |
| Genie never adds a substitute for a named dish without an explicit "yes" (server-enforced offer state; model prose is not shown; an offer clears any older pending preview) | `agent/genie.ts`, `agent/state.ts` | `genie.test.ts` (4 tests), eval S12 |
| OAuth: PKCE S256 only, registered callbacks only, single-use codes, rotating refresh tokens (reuse ends the grant); OAuth tokens work on `/mcp` only and only a signed-in browser can approve | `services/oauth.ts`, `http/oauth-routes.ts` | `oauth.test.ts`, `e2e/oauth.spec.ts` |
| A user can list and disconnect their connected apps; another user's connection id is a 404 | `services/oauth.ts` | `oauth.test.ts`, `e2e/trust.spec.ts` |
| A limit stated in a refused assistant call still stands on the next call | `mcp/server.ts`, `services/cart.ts` | `mcp.e2e`, `redteam.test.ts` |
| The MCP Apps view is read-only, has no network access and writes catalogue text as text | `mcp/widget.ts` | `e2e/mcp-app.spec.ts` |
| Taste preferences can never relax safety rules (separate table, strict schema) | `services/preferences.ts` | `preferences.test.ts` |

## Approval held by a person

For assistants connected with a user or OAuth token, an order that needs extra consent is placed only after `POST /api/approvals/{id}` from the person's browser session (cookie, CSRF header and origin check; bearer tokens are rejected). The approval is bound to the same confirmation, so a changed cart, price or profile voids it. Tests: `apps/api/test/approval.test.ts`. The bearer-accessible web tool route enforces the same approval rules.

## Known limitations (honest)
* Allergen filtering uses dataset metadata. It is **not** a guarantee against real-world cross-contamination and the UI says so.
* Rate limits are in-memory per process; a multi-instance deployment needs a shared store.
* `POST /api/eval/token` is intentionally open (it is the required test contract); it is rate-limited and creates only isolated, token-only users.
* Verified with a real client: Claude Code. Claude Desktop, ChatGPT and Cursor have **not** been verified.
* A stated budget can be raised by sending `replace_max_total`, which is meant for "the user just said a new number". The server cannot check that they did; the order summary still shows the total for approval.
* Evaluation clients must answer the negotiated form or return a preview-specific challenge with the flags. They can still simulate consent. The server cannot prove a human turn from an evaluation token. Ordinary orders also rely on the client asking first.
* Anyone can register an OAuth app under any name; the consent page shows the return address and warns when it is not a familiar one.
* The server trusts forwarded client addresses (it sits behind a proxy), so per-address rate limits can be dodged by a caller that spoofs them.
* Concurrency guarantees were exercised on PGlite (single connection). Re-verify on PostgreSQL (CI job provided).
* Group orders re-check members' constraints at join, add and finalize, not at the host's final placement (the host's own rules are re-checked there). A member who adds an allergen after finalize is not re-validated.
* Open-Meteo and the MET Norway fallback receive the public city centre or a delivery area rounded to 0.1° (roughly 10 km). Weather requests omit names, street addresses and account IDs. If both sources fail, meal timing still works.
* No dependency audit result is recorded yet.

## Reporting
Open a private security advisory on the repository. Please do not file public issues for vulnerabilities.
