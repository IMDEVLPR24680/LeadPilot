#!/bin/sh
# Applies the schema, the audit append-only trigger and (optionally) the seed.
# Run from apps/api. Used by the docker compose `migrate` service and CI.
set -eu

# On AWS, ECS passes the RDS-managed credentials as parts (see src/config/env.ts).
if [ -z "${DATABASE_URL:-}" ] && [ -n "${DB_HOST:-}" ]; then
  # shellcheck disable=SC2016 # the single-quoted text is JavaScript, expanded by node
  DATABASE_URL=$(node -e 'const e=process.env,u=encodeURIComponent;process.stdout.write(`postgresql://${u(e.DB_USER||"leadpilot")}:${u(e.DB_PASSWORD)}@${e.DB_HOST}:${e.DB_PORT||5432}/${e.DB_NAME||"leadpilot"}?schema=public&sslmode=require`)')
  export DATABASE_URL
fi

if [ -d prisma/migrations ] && [ -n "$(ls -A prisma/migrations 2>/dev/null)" ]; then
  echo "Applying migrations"
  pnpm exec prisma migrate deploy
else
  # Until the first migration is generated and committed (see docs/runbook.md),
  # push the schema directly. Never do this against production.
  echo "No migrations found: pushing schema (dev only)"
  pnpm exec prisma db push --skip-generate
fi

pnpm exec prisma db execute --file prisma/sql/001_audit_append_only.sql --schema prisma/schema.prisma

if [ "${SEED:-false}" = "true" ]; then
  echo "Seeding"
  pnpm exec prisma db seed
fi
