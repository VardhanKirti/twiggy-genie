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
| Taste preferences can never relax safety rules (separate table, strict schema) | `services/preferences.ts` | `preferences.test.ts` |

## Known limitations (honest)
* Allergen filtering uses dataset metadata. It is **not** a guarantee against real-world cross-contamination and the UI says so.
* Rate limits are in-memory per process; a multi-instance deployment needs a shared store.
* `POST /api/eval/token` is intentionally open (it is the required test contract); it is rate-limited and creates only isolated, token-only users.
* Claude Desktop / Cursor MCP compatibility has **not** been verified.
* Concurrency guarantees were exercised on PGlite (single connection). Re-verify on PostgreSQL (CI job provided).
* Group orders re-check members' constraints at join, add and finalize, not at the host's final placement (the host's own rules are re-checked there). A member who adds an allergen after finalize is not re-validated.
* Weather requests go to Open-Meteo with a rounded city-centre coordinate only; if it is down the feature degrades to time of day.
* No dependency audit result is recorded yet.

## Reporting
Open a private security advisory on the repository. Please do not file public issues for vulnerabilities.
