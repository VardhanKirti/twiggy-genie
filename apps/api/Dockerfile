# API image. Build from the repo root:  docker build -f apps/api/Dockerfile -t twiggy-api .
FROM node:24-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app
# Manifests first so the dependency layer is cached.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @twiggy/api...
COPY packages/core packages/core
COPY apps/api apps/api
COPY data data
RUN node -e "for (const name of ['latest','baseline-run1-rescored','adversarial-current/latest','holdout-current/latest']) { const report = require('./apps/api/evals/results/'+name+'.json'); if (!report.meta?.run_id || !report.metrics?.headline || !report.results?.length) throw Error('Incomplete evaluation artifact '+name); }"
ENV NODE_ENV=production PORT=3001
EXPOSE 3001
USER node
WORKDIR /app/apps/api
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Run the server directly: no package-manager download at container start (faster, works without internet access).
CMD ["node_modules/.bin/tsx", "src/index.ts"]
