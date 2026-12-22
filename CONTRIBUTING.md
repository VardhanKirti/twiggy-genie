# Contributing

```powershell
pnpm install
pnpm --filter @twiggy/api start         # API + MCP on :3001 (PGlite, auto-seeded; SIM_SPEED=30 for fast order demos)
pnpm --filter @twiggy/web dev           # web on :3000, proxies /api/* to the API
pnpm typecheck; pnpm test               # all packages
pnpm --filter @twiggy/web e2e           # Playwright: own API (:3101) + prod web build (:3100); uses installed Chrome (PW_CHANNEL=msedge to switch)
```

Rules that keep the product trustworthy:
1. **Business rules live in `packages/core` / `apps/api/src/services`**, never in the UI or in prompts. The UI renders backend data; it does not compute prices, safety or status.
2. Every new write path must go through `ops.ts` so MCP, REST and Genie share one policy and one audit trail.
3. A change to safety, confirmation or isolation logic needs a test that fails without it (see `test/commerce.test.ts`, `test/evals.check.test.ts`).
4. Do not weaken or delete a failing test. Fix the cause or document the limitation.
5. Never commit `.env`. Never paste keys into issues or chat.
6. No fabricated metrics: the dashboard reads only `apps/api/evals/results/*.json`.
