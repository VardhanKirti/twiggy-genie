# Hardening change log — 2026-12-22

## Recovery checkpoint

Before editing, a private tar archive was created in the Codex writable visualization directory at `twiggy-before-hardening.tar` (8,690,688 bytes). It captures the existing repository, Git metadata, local configuration, and both tracked and untracked work. It excludes generated dependency, Next build, coverage and browser report directories. Those can be reproduced from the lockfile and scripts. SHA-256: `06BD77C7B78963D9FB059E4DF372EA0002A680B30C60F8408CFD7067CF3C2A1A`. The archive contains local secrets and must remain private. Restore into a separate directory for comparison before copying any files back. Existing work was preserved; there is no Git reset, commit, push or public release in this session.

## Implementation

- Cart-level request constraints now persist in the database (migration 0004). Temporary diet can only tighten, allergens accumulate and explicit budget uses the smallest established cap. Add, quantity change, replacement, view, preview and placement share this policy. Clearing the cart starts a fresh request. Alternative suggestions respect temporary safety constraints.
- Profile reads for consequential operations use a row lock inside the transaction. Profile PATCH preserves omitted allergens, including when changing an unrelated field.
- Unknown allergens fail closed. Prototype-property names submitted as allergen labels are handled as unknown strings. Currency caps accept whole paise only.
- Confirmation snapshot includes effective request safety and group association. Idempotent placement retries must match the original confirmation and owner. Reusing a key with a different preview is rejected.
- Group finalization is atomic and identifies the group checkout on the cart (migration 0005). Existing group carts with exact matching contents are backfilled. Ambiguous legacy groups require a fresh checkout. Membership/item changes are serialized on the group row. Checkout validates the latest group contents and member profiles; cancelled, expired or changed groups are rejected. Editing a finalized cart detaches it from the group as a personal cart.
- Genie applies temporary safety and budget parameters to cart operations as well as discovery. Discovery verifies named dishes against catalogue names even when excluded. The cart specialist is restricted to the selected item and requested quantity in a shortlist flow. It cannot repeatedly add the chosen dish in that turn. A router failure cannot authorize a mutation, and intervening questions end the pending preview approval exchange. Error recovery refreshes cart state when possible and avoids false claims that no mutation occurred. Cancellation availability also checks user text.
- PostgreSQL advisory locks in a separate bounded pool serialize conversation turns across processes. PGlite keeps its local mutex. Native lock contention and cleanup have deterministic tests.
- Genie can request verified usual dishes derived from real order history through its existing profile tool, with user preference-memory opt-out honored. Live order status is subscribed to in chat cards. These AI-facing integrations have been typechecked; no live model validation was performed.
- Replaced the deprecated web lint command with pinned Oxlint and added an application-source lint gate to CI.
- Updated README, architecture, requirements, evaluation and walkthrough documentation; historical evaluation artifacts were not overwritten.

## Verification evidence

All verification here is non-AI. No AI evaluation, provider call, role battery or LLM credit use was requested or performed. The explicitly excluded API test files were genie.test.ts, llm.chain.test.ts and evals.check.test.ts. Browser execution selected only core and bonus specs.

| Check | Recorded result |
| --- | --- |
| Workspace TypeScript | passed API, core and web |
| Lint | passed |
| Core coverage | 50 passed; 100% statements and branches |
| PGlite API | 157 passed; 1 native-only skip (15 files) |
| Native PostgreSQL 16.16 API | 159 passed (15 files), final run |
| Native scoped domain coverage | 96.43% statements, 90.45% branches, 95.98% functions, 98.55% lines |
| Chrome production-build commerce and bonus browser suite | 16 passed; clean final exit |
| Original datasets / existing eval artifacts | no changes |

The native tests used an isolated disposable PostgreSQL cluster with a fresh database and a temporary package-distributed PostgreSQL 16.16 binary. The cluster was shut down after every run. Earlier browser teardown stalled; after identifying and stopping only the servers launched by that run, the subsequent browser run exited successfully.

After adding checkout-expiry enforcement and tightening cancellation routing, the group suite passed 14/14 on PGlite, lint and all workspace typechecks passed again, and the fresh native 159-test coverage run passed. The 16 browser tests predate these final small changes.

## Outstanding gates and limitations

- Live agent quality, the 40-intent post-change evaluation, LLM cost and end-to-end agent latency remain unverified by design. Existing historical model scores are unchanged. AI-facing edits cannot establish improved task-success percentages.
- Public GitHub and hosted production deployment remain open. No remote is configured; GitHub CLI reported invalid credentials. Dataset redistribution rights remain unresolved. No public upload was attempted.
- Docker and hosted PostgreSQL production smoke tests remain open. Native local PostgreSQL tests now provide evidence for database locking behavior, but hosted environments may differ.
- Natural language extraction, semantic substitutions, maliciously phrased cancellation, and soft ranking remain dependent in part on interpretation. Exact catalogue-name matching and deterministic transaction rules improve the boundary; comprehensive language understanding requires future model verification.
- Row locks preserve transaction safety. Concurrent groups sharing a host or member can still contend for locks, and database deadlock retries have not been exhaustively exercised.
- The browser suite exercised existing manual commerce flows, group orders and recommendations. The new chat-card live SSE and preference context integrations were not browser-tested with an actual AI service.

