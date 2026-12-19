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
| Extraction worker | `cd services/extractor; uv run celery -A extractor.worker worker -Q extraction -c 1 --pool solo` | |
| Fixture websites (offline extraction) | `cd services/extractor; uv run python -m extractor.fixtures.server --port 8080` | needs `*.test` hosts: in Docker use `--profile fixtures` |
| Agents | `cd services/agents; uv run uvicorn agents.main:app --reload --port 8002 --app-dir src` | http://localhost:8002/health |
| Whole stack in Docker | `pnpm stack:up` | same ports |
| Whole stack + fixture sites | `docker compose --env-file .env -f infra/docker-compose.yml --profile app --profile fixtures up -d --build` | see [phase-2-demo.md](phase-2-demo.md) |
| Stop Docker stack | `pnpm stack:down` | |
| Send worker (campaigns, webhook retries) | `pnpm --filter @leadpilot/api start:worker` after a build, or just `pnpm dev` with `RUN_WORKERS=true` | Docker: `api-worker` |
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
| `sales.textile2@leadpilot.local` | Sales Staff (Textile Sales group; second rep for round-robin) | optional |
| `sales.it@leadpilot.local` | Sales Staff (IT Sales group) | optional |
| `viewer@leadpilot.local` | Viewer | optional |

## Tests

| Suite | Command | Needs |
|---|---|---|
| Unit (TS) | `pnpm test` | nothing |
| API e2e | `pnpm --filter @leadpilot/api test:e2e` | `db:up`, then once `pnpm --filter @leadpilot/api test:e2e:prepare` (migrates and seeds the separate `leadpilot_test` database). **Resets 2FA on the seeded accounts** and creates test users. |
| Web e2e | `pnpm --filter @leadpilot/api demo:reset`, then `pnpm --filter @leadpilot/web test:e2e` | Running stack; once `pnpm --filter @leadpilot/web exec playwright install chromium`. Set `AUTH_RATE_LIMIT_PER_MINUTE=60` in `.env` before `pnpm stack:up`: the suite signs in more than 5 times a minute. |
| Python | `uv run pytest` in each service | nothing (the extractor tests run a real Scrapy crawl against a local fixture server) |
| Lint / types | `pnpm lint`, `pnpm typecheck`, `uv run ruff check .`, `uv run mypy src tests` | |

## Common tasks

**Unlock a user / reset their password**: Users → ⋯ → *Set temporary password* (also clears lockout). Or *Enable* for a locked-out user.

**User lost their 2FA device**: they can use a recovery code. Otherwise a user with `security:manage` uses Users → ⋯ → *Reset 2FA*; they enrol again at next sign-in if their role requires it.

**Locked out of every Super Admin account (dev)**: re-run the seed with a new `SEED_ADMIN_EMAIL`, or in `psql` clear `twofa_enabled`/`locked_until` for the user. Production break-glass procedure: P6.

**Add a permission**: add it to `packages/shared/src/permissions.ts`, rebuild shared, re-run the seed (Super Admin gets it automatically), then grant it to other roles in the matrix.

**Schema change**: edit `apps/api/prisma/schema.prisma`, then `pnpm db:migrate --name <change>` and commit the migration. CI fails if migrations and schema drift.

**Rotate dev keys**: changing `DATA_ENCRYPTION_KEY` makes existing encrypted rows unreadable, and changing `BLIND_INDEX_KEY` breaks email lookup. In dev, drop the database (`pnpm stack:down; docker volume rm leadpilot_pgdata`) and re-seed. Production rotation (`v2` keys) is a P6 procedure.

**Extraction settings** (`.env`):

| Variable | Meaning |
|---|---|
| `PLACES_MODE` | `fixture` (recorded results, default) or `live` (needs `GOOGLE_PLACES_API_KEY`) |
| `LLM_PROVIDER` | `mock` (classifier always answers "Other", 0.3; CRO agent answers from fixed rules) or `anthropic` (needs `ANTHROPIC_API_KEY`; model `LLM_MODEL`, default `claude-opus-5-5`) |
| `CRAWL_DELAY_SECONDS` | Delay between requests to the same site. Keep 5 or more for real sites. |
| `CRAWLER_CONTACT_URL` | Shown in the bot's User-Agent: a page explaining who runs it and how to opt out |
| `EMAIL_MX_CHECK` | Drop emails whose domain has no MX record. Turn off for fixtures. |
| `INTERNAL_SERVICE_TOKEN` | Shared by api, extractor and agents. At least 32 characters. |
| `SCHEDULER_ENABLED` | Runs scheduled sources, re-dispatches stuck jobs and the daily retention sweep. Off in API tests. |

**Messaging settings** (`.env`):

| Variable | Meaning |
|---|---|
| `DRY_RUN` | `true` (default): SES and Meta are never called. SMTP still works when it points at a local catcher (Mailpit), otherwise mail goes to the mock outbox. |
| `EMAIL_PROVIDER` | `smtp` (Mailpit in dev), `ses`, or `mock` (tests) |
| `WHATSAPP_PROVIDER` | `mock` (default; play it from the WhatsApp simulator) or `meta` |
| `RUN_WORKERS` | Runs the send queue and dispatcher in this process. In Docker only `api-worker` has it on. |
| `TRACKING_SECRET` | Signs click-tracking links. At least 32 characters; changing it breaks links in emails already sent. |
| `PUBLIC_BASE_URL` | Where unsubscribe and tracking links point (the web app's public URL) |
| `SES_SNS_TOPIC_ARNS` | Comma-separated SNS topics whose SES notifications are accepted |
| `META_ACCESS_TOKEN`, `META_WABA_ID`, `META_APP_SECRET`, `META_VERIFY_TOKEN` | See [whatsapp-integration.md](whatsapp-integration.md). Production refuses the `dev-` defaults. |

**A campaign paused itself**: the reason is on the campaign page. *Bounce rate over 5%*: clean the audience (bad addresses are already suppressed), then resume once the rate is back under, or cancel. *Complaint rate over 0.1%*: stop and review the template and audience before sending again. *WhatsApp quality dropped*: the number is flagged; wait for Meta to restore GREEN (the daily poll or a webhook clears the flag), then resume.

**Emails aren't going out**: is the campaign *running* and inside its send window? Check `docker compose logs api-worker`. Domain or number caps (Sending settings) are shared by every campaign. Failed jobs are kept in the BullMQ `send` queue (5 attempts with backoff) as the dead-letter list.

**Someone asks to stop all messages**: add their email or phone on **Suppression list** (it also links and opts out the matching contact). Removing an entry is possible except for erasure requests; only do it when the person asks to hear from you again.

**CRO agent** (see [cro-agent.md](cro-agent.md)):

| Variable | Meaning |
|---|---|
| `LLM_PROVIDER` | `mock` answers from fixed rules (dev, CI, demos; no cost); `anthropic` uses `ANTHROPIC_API_KEY` and `LLM_MODEL` |
| `AGENTS_URL` | Where the API reaches the agents service |

Everything else (modes, reply delay, budget, handover score, weights, escalation words, knowledge base) is on the **CRO agent** page.

**The agent isn't answering**: is the channel's mode *Off*? Is the conversation *escalated*, *handed over* or taken over (the inbox header shows who handles it)? Is the contact suppressed? Check `docker compose logs api-worker agents`. Jobs wait for the reply delay (45 s by default); failed turns are retried 3 times in the BullMQ `cro` queue, then the conversation is escalated with the reason.

**Many conversations say "Daily AI budget reached"**: the budget on the CRO agent page is spent for the UTC day. Raise it or wait; escalated conversations need a person or **Hand back to AI**.

**A reply was held back**: the escalation reason says why (a link, price, date or promise not in the approved knowledge base, or a human claim). If the fact is right, add it to the knowledge base and approve it, then answer the prospect yourself or hand the conversation back.

**A qualified lead has no owner**: its industry has no staff group, or the group has no active member who can see qualified leads. Managers get a notification; assign it from the lead page, and add staff to the group (Groups) so the next ones are assigned automatically.

**External CRM push failed**: the lead page shows the error; it is retried every minute while a connector is set, or click **Retry**.

**A rule didn't fire** (Automation → Run log, filter by the rule):
- Is the rule **On**, and is automation not paused (red banner)?
- Did the lead match the conditions? Leads that don't match get no run; **Preview** in the rule shows who matches now.
- "No reply" rules look only up to 7 days past their X days, and fire once per message we sent.
- Scheduled rules use the business time zone and don't replay ticks from before they were switched on.
- The engine runs on `api-worker`: `docker compose logs api-worker`.

**A run says "Waiting for send hours"**: it goes out when the campaign's send window, or 9:00–18:00 on working days in the contact's country, opens. Nothing to do.

**Runs are skipped**: the reason is on each run. The common ones are expected: *No WhatsApp opt-in*; *Already sent an automated message… in the last 24 hours*; *3 follow-ups already sent without a reply*; *On the suppression list*.

**Failed runs** (dead letters, after 5 tries): the error is on the run, and managers get a notification. Fix the cause (a deleted template, a provider down), then **Retry**, or **Dismiss** it.

**Stop all automation now**: Automation → Settings → **Pause automation**. Events during the pause are not replayed.

**Dashboard numbers look stale for past days**: Analytics → **Recount** drops the cached days in the range. Totals are always live; only the day-by-day charts are cached.

**A source is blocked**: it hit a CAPTCHA or refused the crawler. Check the reason on the source card. Don't try to get around it: switch to a licensed data provider for that source, or remove it. **Unblock** returns it to *paused*.

**A job is stuck in queued**: the extractor or worker is down, or Redis is unreachable. The API re-sends queued jobs every minute after 2 minutes. Check `docker compose logs extractor extractor-worker`. Cancel the job from Sources & jobs if needed; the worker stops at its next progress report.

**A lead keeps coming back after deletion**: it's re-discovered by a scheduled source. Erase it through **Data requests** instead, which adds it to the suppression list (P3 senders honour it), or pause the source.

**Adding an industry**: Industries → New industry. Keywords are whole words or phrases, matched case-insensitively; a match in the company name counts 3×, title/description 2×, body text 1×.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Launch refused: identity / domain not verified | Expected with `DRY_RUN=false`: set the sending identity and pass the DNS check in Sending settings. |
| Meta webhook returns 403 | `META_APP_SECRET` doesn't match the app, or a proxy changed the body. The signature is over the raw bytes. |
| SES webhook returns 403 | Topic ARN not in `SES_SNS_TOPIC_ARNS`, or the SNS signature failed. |
| `Invalid environment configuration` on API start | A required `.env` value is missing or a key isn't 32 bytes base64. |
| Login works but every page bounces to /login | Browser blocked the `Secure` cookie: use `http://localhost`, not an IP address, or set `COOKIE_SECURE=false` locally. |
| `CSRF_FAILED` | The request didn't send `X-CSRF-Token`; use the web client (`lib/api.ts`) or a Bearer token. |
| 2FA code always rejected | Check the device clock; codes are valid ±30 s and each one works once. |
| `audit_logs is append-only` error | Expected: something tried to change an audit row. |
| `db push` warning in the migrate container | No migration found; check `apps/api/prisma/migrations` is present. |
| "Too many attempts. Wait a minute and try again." on sign-in | Per-IP limit on credential endpoints (`AUTH_RATE_LIMIT_PER_MINUTE`, default 5). Wait a minute; for automated test runs raise it in `.env` and restart the API. |
| `wsl --status` says virtualization is not enabled | Turn on Intel VT-x / AMD SVM in the BIOS/UEFI, then restart. |
| Extraction job fails with `Places API rejected the key` | `GOOGLE_PLACES_API_KEY` is wrong or the Places API (New) isn't enabled for the project. |
| Every lead goes to the review queue | `LLM_PROVIDER=mock`, or industry keywords don't match the sites. Set `LLM_PROVIDER=anthropic` with a key, or add keywords. |
| `pnpm build` fails with `EPERM … symlink` | Only the Docker build uses Next.js standalone output (`NEXT_OUTPUT=standalone`); don't set it on Windows. |
