# LeadPilot runbook

## Prerequisites (Windows)

```powershell
winget install OpenJS.NodeJS.LTS Python.Python.3.12 Docker.DockerDesktop Git.Git astral-sh.uv
npm install -g pnpm@10.18.0        # Node 25+ no longer ships corepack
```

Open a new terminal afterwards so PATH updates. Docker Desktop needs WSL 2 (`wsl --install --no-distribution`, as administrator) and CPU virtualization turned on in the BIOS/UEFI (Intel VT-x / AMD SVM). Start Docker Desktop once.

## First-time setup

```powershell
Copy-Item .env.example .env        # dev-only keys; generate new ones for any shared environment
pnpm install                       # creates pnpm-lock.yaml: commit it
pnpm db:up                         # Postgres 17, Redis, Mailpit
pnpm --filter @leadpilot/shared build
pnpm db:deploy                     # applies migrations + the audit append-only trigger
pnpm db:seed                       # roles, permissions, industries, groups, demo users, fake companies
```

Python services:

```powershell
cd services/extractor; uv sync; cd ../agents; uv sync; cd ../..
```

## Running

| What | Command | URL |
|---|---|---|
| API + web with hot reload | `pnpm dev` | http://localhost:3000 (console), http://localhost:4000/docs (Swagger) |
| Extractor | `cd services/extractor; uv run uvicorn extractor.main:app --reload --port 8001 --app-dir src` | http://localhost:8001/health |
| Agents | `cd services/agents; uv run uvicorn agents.main:app --reload --port 8002 --app-dir src` | http://localhost:8002/health |
| Whole stack in Docker | `pnpm stack:up` | same ports |
| Stop Docker stack | `pnpm stack:down` | |
| Mail catcher | (with `db:up`) | http://localhost:8025 |

The Docker `migrate` service applies migrations, or pushes the schema when no migration exists yet, then the audit trigger and the seed.

## Seeded accounts (dev only)

Passwords come from `SEED_ADMIN_PASSWORD` / `SEED_DEMO_PASSWORD` in `.env`.

| Email | Role | 2FA |
|---|---|---|
| `SEED_ADMIN_EMAIL` (default `admin@leadpilot.local`) | Super Admin | forced at first sign-in |
| `ops.admin@leadpilot.local` | Admin | forced at first sign-in |
| `campaigns@leadpilot.local` | Campaign Manager | optional |
| `sales.textile@leadpilot.local` | Sales Staff (Textile Sales group) | optional |
| `sales.it@leadpilot.local` | Sales Staff (IT Sales group) | optional |
| `viewer@leadpilot.local` | Viewer | optional |

## Tests

| Suite | Command | Needs |
|---|---|---|
| Unit (TS) | `pnpm test` | nothing |
| API e2e | `pnpm --filter @leadpilot/api test:e2e` | `db:up`, then once `pnpm --filter @leadpilot/api test:e2e:prepare` (migrates and seeds the separate `leadpilot_test` database). **Resets 2FA on the seeded accounts** and creates test users. |
| Web e2e | `pnpm --filter @leadpilot/api demo:reset`, then `pnpm --filter @leadpilot/web test:e2e` | Running stack; once `pnpm --filter @leadpilot/web exec playwright install chromium`. Set `AUTH_RATE_LIMIT_PER_MINUTE=60` in `.env` before `pnpm stack:up`: the suite signs in more than 5 times a minute. |
| Python | `uv run pytest` in each service | nothing |
| Lint / types | `pnpm lint`, `pnpm typecheck`, `uv run ruff check .`, `uv run mypy src tests` | |

## Common tasks

**Unlock a user / reset their password**: Users → ⋯ → *Set temporary password* (also clears lockout). Or *Enable* for a locked-out user.

**User lost their 2FA device**: they can use a recovery code. Otherwise a user with `security:manage` uses Users → ⋯ → *Reset 2FA*; they enrol again at next sign-in if their role requires it.

**Locked out of every Super Admin account (dev)**: re-run the seed with a new `SEED_ADMIN_EMAIL`, or in `psql` clear `twofa_enabled`/`locked_until` for the user. Production break-glass procedure: P6.

**Add a permission**: add it to `packages/shared/src/permissions.ts`, rebuild shared, re-run the seed (Super Admin gets it automatically), then grant it to other roles in the matrix.

**Schema change**: edit `apps/api/prisma/schema.prisma`, then `pnpm db:migrate --name <change>` and commit the migration. CI fails if migrations and schema drift.

**Rotate dev keys**: changing `DATA_ENCRYPTION_KEY` makes existing encrypted rows unreadable, and changing `BLIND_INDEX_KEY` breaks email lookup. In dev, drop the database (`pnpm stack:down; docker volume rm leadpilot_pgdata`) and re-seed. Production rotation (`v2` keys) is a P6 procedure.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Invalid environment configuration` on API start | A required `.env` value is missing or a key isn't 32 bytes base64. |
| Login works but every page bounces to /login | Browser blocked the `Secure` cookie: use `http://localhost`, not an IP address, or set `COOKIE_SECURE=false` locally. |
| `CSRF_FAILED` | The request didn't send `X-CSRF-Token`; use the web client (`lib/api.ts`) or a Bearer token. |
| 2FA code always rejected | Check the device clock; codes are valid ±30 s and each one works once. |
| `audit_logs is append-only` error | Expected: something tried to change an audit row. |
| `db push` warning in the migrate container | No migration found; check `apps/api/prisma/migrations` is present. |
| "Too many attempts. Wait a minute and try again." on sign-in | Per-IP limit on credential endpoints (`AUTH_RATE_LIMIT_PER_MINUTE`, default 5). Wait a minute; for automated test runs raise it in `.env` and restart the API. |
| `wsl --status` says virtualization is not enabled | Turn on Intel VT-x / AMD SVM in the BIOS/UEFI, then restart. |
| `pnpm build` fails with `EPERM … symlink` | Only the Docker build uses Next.js standalone output (`NEXT_OUTPUT=standalone`); don't set it on Windows. |
