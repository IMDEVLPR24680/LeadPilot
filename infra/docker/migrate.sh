#!/bin/sh
# Applies the schema, the audit append-only trigger and (optionally) the seed.
# Run from apps/api. Used by the docker compose `migrate` service and CI.
set -eu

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
