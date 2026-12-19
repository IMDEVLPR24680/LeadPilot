# syntax=docker/dockerfile:1.7
# Build context: repository root.

FROM node:22-alpine AS base
RUN apk upgrade --no-cache && apk add --no-cache openssl libc6-compat && corepack enable
WORKDIR /repo
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true

# ── Dependencies (cached on manifests only) ──────────────────────────────────
FROM base AS deps
COPY package.json pnpm-workspace.yaml turbo.json tsconfig.base.json eslint.config.mjs ./
COPY pnpm-lock.yaml* ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile --filter "@leadpilot/api..."; \
    else pnpm install --filter "@leadpilot/api..."; fi

# ── Build ─────────────────────────────────────────────────────────────────────
FROM deps AS build
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter "@leadpilot/api..." build

# ── One-shot migrate + seed (docker compose `migrate` service) ────────────────
FROM build AS migrate
WORKDIR /repo/apps/api
COPY infra/docker/migrate.sh /usr/local/bin/migrate.sh
CMD ["sh", "/usr/local/bin/migrate.sh"]

# ── Runtime ──────────────────────────────────────────────────────────────────
# Phase 1 keeps the full workspace install for simplicity; P6 slims this with
# `pnpm deploy --prod` once the image is load-tested.
FROM node:22-alpine AS runtime
# The app only needs `node`: drop the bundled package managers (npm, corepack,
# yarn) so their dependencies don't ship, and patch the OS packages.
RUN apk upgrade --no-cache && apk add --no-cache openssl libc6-compat \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production
COPY --from=build --chown=node:node /repo /repo
WORKDIR /repo/apps/api
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --retries=5 \
  CMD wget -qO- http://127.0.0.1:4000/api/v1/health/live >/dev/null || exit 1
CMD ["node", "dist/main.js"]
