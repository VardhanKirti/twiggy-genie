# Web image. Build from the repo root:  docker build -f apps/web/Dockerfile --build-arg API_ORIGIN=http://api:3001 -t twiggy-web .
# API_ORIGIN is baked into the Next.js rewrites at BUILD time (the browser only ever talks to this origin; /api/* is proxied).
FROM node:24-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @twiggy/web...
COPY packages/core packages/core
COPY apps/web apps/web
ARG API_ORIGIN=http://api:3001
ENV API_ORIGIN=$API_ORIGIN NEXT_TELEMETRY_DISABLED=1
WORKDIR /app/apps/web
RUN pnpm exec next build
ENV NODE_ENV=production
EXPOSE 3000
USER node
CMD ["node_modules/.bin/next", "start", "-p", "3000"]
