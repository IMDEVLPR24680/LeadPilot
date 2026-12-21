# syntax=docker/dockerfile:1.7
# Build context: repository root.

FROM node:22-alpine AS base
RUN apk upgrade --no-cache && apk add --no-cache libc6-compat && corepack enable
WORKDIR /repo
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
COPY package.json pnpm-workspace.yaml turbo.json tsconfig.base.json eslint.config.mjs ./
COPY pnpm-lock.yaml* ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile --filter "@leadpilot/web..."; \
    else pnpm install --filter "@leadpilot/web..."; fi

FROM deps AS build
# Next bakes rewrites in at build time: this is where the web server proxies /api/v1.
ARG API_INTERNAL_URL=http://api:4000
# Browser error reporting (optional) is also fixed at build time; the DSN is public by design.
ARG NEXT_PUBLIC_SENTRY_DSN=
ARG NEXT_PUBLIC_DEPLOY_ENV=dev
ENV API_INTERNAL_URL=$API_INTERNAL_URL NEXT_OUTPUT=standalone \
    NEXT_PUBLIC_SENTRY_DSN=$NEXT_PUBLIC_SENTRY_DSN NEXT_PUBLIC_DEPLOY_ENV=$NEXT_PUBLIC_DEPLOY_ENV
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN pnpm --filter "@leadpilot/web..." build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:3000/login >/dev/null || exit 1
CMD ["node", "apps/web/server.js"]
