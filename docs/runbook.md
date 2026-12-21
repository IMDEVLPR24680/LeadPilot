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

In production the seed adds only reference data (roles, permissions, industries, templates,
rules switched off, an unapproved placeholder knowledge base) and one Super Admin from
`SEED_ADMIN_EMAIL`; see [deployment.md](deployment.md#3-staging).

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

**Locked out of every Super Admin account (dev)**: re-run the seed with a new `SEED_ADMIN_EMAIL`, or in `psql` clear `twofa_enabled`/`locked_until` for the user. In staging or production, see [Break-glass](#break-glass-every-super-admin-is-locked-out).

**Add a permission**: add it to `packages/shared/src/permissions.ts`, rebuild shared, re-run the seed (Super Admin gets it automatically), then grant it to other roles in the matrix.

**Schema change**: edit `apps/api/prisma/schema.prisma`, then `pnpm db:migrate --name <change>` and commit the migration. CI fails if migrations and schema drift.

**Rotate dev keys**: changing `DATA_ENCRYPTION_KEY` makes existing encrypted rows unreadable, and changing `BLIND_INDEX_KEY` breaks email lookup. In dev, drop the database (`pnpm stack:down; docker volume rm leadpilot_pgdata`) and re-seed. In staging and production these two keys can't be rotated yet; see [Rotating secrets](#rotating-secrets).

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

**A campaign paused itself** (more in [production](#a-campaign-paused-itself)): the reason is on the campaign page. *Bounce rate over 5%*: clean the audience (bad addresses are already suppressed), then resume once the rate is back under, or cancel. *Complaint rate over 0.1%*: stop and review the template and audience before sending again. *WhatsApp quality dropped*: the number is flagged; wait for Meta to restore GREEN (the daily poll or a webhook clears the flag), then resume.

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

## Production operations (AWS)

Staging and production run in one AWS account in eu-west-1, as separate stacks (`leadpilot-staging`,
`leadpilot-production`). How they are built and deployed is in [deployment.md](deployment.md);
what is watched is in [monitoring.md](monitoring.md). Every alert email links to a section below.

You need the AWS CLI signed in with an admin role. Commands take `--region eu-west-1`; the
cluster is `leadpilot-ENV` and the services are `web`, `api`, `api-worker`, `extractor`,
`extractor-worker` and `agents`.

```bash
# What is running, and the last events of a service
aws ecs describe-services --cluster leadpilot-production --services api --query 'services[0].{running:runningCount,desired:desiredCount,events:events[0:5].message}'
# Logs of the last 30 minutes
aws logs tail /leadpilot/production/api --since 30m
```

### API errors

*ApiErrorRateHigh*: more than 1% of API requests failed (5xx) for 10 minutes.

1. Sentry shows the errors, grouped. A new group right after a deploy points at the deploy: roll back (below).
2. `aws logs tail /leadpilot/ENV/api --since 15m --filter-pattern '"level":50'` for the log lines.
3. Database or Redis errors (`P1001`, `P2024`, `ECONNREFUSED`): check the RDS and ElastiCache alarms and the console. `P2024` (pool timeout) under load means too few API tasks: scale out (below).
4. Everything failing at once: the API may not start. `describe-services` shows the stopped reason; a missing secret key (`ResourceInitializationError`) means the app secret lacks a key: run `infra/scripts/init-secrets.mjs` again.

### Slow API

*ApiLatencyHigh*: API p95 above 800 ms for 15 minutes.

1. The Grafana dashboard's "p95 by route" shows which route. X-Ray traces of that route show which query.
2. RDS Performance Insights (console → RDS → the instance) shows the top SQL.
3. Many people on the lead list or analytics at once is expected to be fine (load test: 50 users, p95 122 ms). If CPU on the API tasks is high, scale out: `aws ecs update-service --cluster leadpilot-ENV --service api --desired-count 3`. Autoscaling also adds tasks at 60% CPU.

### Queue backing up

*QueueBackingUp* (oldest waiting job over 10 minutes) or *QueueJobsFailing*.

1. The alert names the queue: `send` (campaign messages), `cro` (agent replies), `automation` (rule runs) or `provider-events` (webhook events).
2. Is `api-worker` running? `describe-services --services api-worker`. If it keeps restarting, its logs say why.
3. Waiting but not failing: the worker is busy. Campaign sends wait for throttles and send windows on purpose, so a big campaign alone doesn't raise this. Scale the worker: `--service api-worker --desired-count 2`. Workers share the queues safely (Redis locks).
4. Failing: the error is on the job. `send`: provider errors (SES sandbox, Meta token expired); the run log or campaign page shows them. `cro`: the agents service or the model provider. Failed sends and agent turns retry with backoff and then stay as dead letters.
5. `provider-events` jobs that fail stay on their event row and are retried by the dispatcher every minute, 5 times, then admins are notified.

### A campaign paused itself

*CampaignAutoPaused* or *WhatsAppQualityDropped*. The reason is on the campaign page.

- *Bounce rate over 5%*: the bad addresses are already suppressed. Look at where the leads came from (Sources) and clean or narrow the audience; resume only when the rate is back under, or cancel.
- *Complaint rate over 0.1%*: stop. Review the template and the audience before sending again; complaints harm the sending domain for every campaign.
- *WhatsApp quality dropped*: Meta lowered the number's rating. Pause WhatsApp campaigns on that number, review the template, and wait for GREEN (the daily poll or a webhook clears the flag), then resume.

### No email events arrive

Campaign stats show sends but never *delivered*, bounces or complaints. Without them nothing is
suppressed and auto-pause can't work, so stop sending (pause the campaigns) until it's fixed.

1. Is the SES subscription confirmed? `aws sns list-subscriptions-by-topic --topic-arn <ses_events_topic output>`:
   `PendingConfirmation` means the API never answered; replace it as in [deployment.md §3](deployment.md#3-staging).
2. API logs: `SNS message from a topic that isn't allowed` means `SES_SNS_TOPIC_ARNS` doesn't
   match the topic (redeploy after `terraform apply`). `Invalid signature` means the request
   didn't come from SNS.
3. Is the configuration set used? The task's `SES_CONFIGURATION_SET` must name it.

### Automation

*AutomationDeadLetters*: rule runs that failed 5 times. Automation → Run log, filter *Failed*: the error is on each run. Fix the cause (a deleted template, a provider down), then **Retry**, or **Dismiss**. To stop everything: Automation → Settings → **Pause automation**.

### CRO agent

*CroBudgetReached*: the agent stopped for today; conversations wait for staff. Raise the daily budget on the CRO agent page if the spend is expected, or leave it: it resets at midnight UTC. A sudden jump in spend is worth a look at the conversations first (a loop, or someone testing the agent).

### Extraction

*ExtractionFailing*: more than 3 failed jobs in a day. Sources & jobs shows the error. `Places API rejected the key`: the key in the app secret. A source marked *blocked* hit a CAPTCHA or refused the crawler: never work around it; switch that source to a licensed data provider or remove it.

### A service is down

*TargetDown*: a service stopped answering metrics for 5 minutes.

1. `describe-services` for it: running count, the last events, the stopped reason of the last task.
2. ECS replaces failed tasks by itself, and a deploy whose tasks don't become healthy rolls back by itself (circuit breaker). If tasks keep failing, roll back (below).
3. All services down at once: RDS or Redis, the NAT gateway, or the AWS region. Check the AWS Health Dashboard.

### Deploy and roll back

Staging deploys on every green CI run on `main`; production deploys when a tag `v*` is pushed
(`.github/workflows/deploy.yml`). Each deploy runs the migrate task first and stops if it fails,
then updates all services and waits until they are stable.

To roll back, run the **Deploy** workflow by hand: Actions → Deploy → Run workflow, choose the
previous good tag under *Use workflow from* and the environment. The images for that commit are
still in ECR, so nothing is rebuilt. A migration is
not rolled back by this: migrations are written to be backwards-compatible with the previous
release (add columns, don't drop or rename in the same release).

### Restore drill (monthly)

```bash
ENV=staging ./infra/scripts/restore-drill.sh      # then the same with ENV=production
```

It restores the database to a few minutes ago into a temporary instance, runs the check task
(row counts against the live database, a sample of encrypted columns decrypts, erasures since
the restore point applied again), prints a report with the time it took, and deletes the copy.
Targets: restore under 1 hour (RTO), data at most 5 minutes old (RPO). Paste the report into
[load-test-results.md](load-test-results.md#restore-drills). If it fails, treat it as an incident:
an untested backup isn't a backup.

### Restoring for real

1. Stop the damage first: scale `api-worker` and `extractor-worker` to 0 so nothing sends or writes in the background.
2. RDS → Automated backups → **Restore to point in time**, just before the problem, as a new instance (`leadpilot-ENV-restored`). Same subnet group, security group and parameter group.
3. Run the check against it: `restore-drill.sh` does this for a copy; for the real one, run the migrate task with the command `node dist/scripts/restore-check.js` and `DRILL_DB_HOST` set to the new endpoint. It applies erasures recorded since the restore point again, so a person who asked to be forgotten stays forgotten.
4. Point the app at it: rename the broken instance (`leadpilot-ENV` → `leadpilot-ENV-broken`), then the restored one to the original name, so the endpoint the tasks use is unchanged. Force a new deployment of every service, then scale the workers back up. Run `terraform plan` afterwards: it should show no changes to the instance; if it does, import the restored instance before applying anything.
5. Keep the broken instance until the incident is closed, then delete it.

The monthly drill rehearses steps 2 and 3. The switch-over (step 4), including the database
password that RDS manages in Secrets Manager, has not been rehearsed yet: do it once in staging
before production holds real data (go-live checklist in [deployment.md](deployment.md)).

The weekly copy in eu-central-1 (AWS Backup) is for losing the whole eu-west-1 region: restore it there and follow [deployment.md](deployment.md) with `region = "eu-central-1"`.

### Rotating secrets

All application secrets are keys in `leadpilot/ENV/app` (Secrets Manager). Tasks read them at
start, so after a change run the Deploy workflow (or force a new deployment of each service).

| Key | How to rotate | Effect |
|---|---|---|
| `JWT_ACCESS_SECRET`, `JWT_CHALLENGE_SECRET` | New random value (48 bytes, base64) | Everyone signs in again |
| `INTERNAL_SERVICE_TOKEN` | New value, then deploy all services together | Brief errors between services during the deploy |
| `TRACKING_SECRET` | Avoid: click links in emails already sent stop working | |
| `META_APP_SECRET`, `META_ACCESS_TOKEN`, `META_VERIFY_TOKEN` | In Meta first, then here | See [whatsapp-integration.md](whatsapp-integration.md) |
| `ANTHROPIC_API_KEY`, `GOOGLE_PLACES_API_KEY` | New key at the provider, then here, then revoke the old one | |
| Database password | RDS manages and rotates it; tasks get it at start | Deploy after a rotation |
| `DATA_ENCRYPTION_KEY`, `BLIND_INDEX_KEY` | **Not supported yet.** Changing either makes every encrypted column unreadable. Keep them; if one leaks, treat it as an incident | Planned: `enc:v2:` values with re-encryption |

`init-secrets.mjs` only adds missing keys and never replaces one, so it is safe to run again.

### Break-glass: every Super Admin is locked out

First try the normal way: another Super Admin or an Admin with *Security* rights can reset
2FA or set a temporary password (Users → ⋯). If nobody can:

1. In Secrets Manager, set `SEED_ADMIN_EMAIL` to a new address that is not yet a user, and `SEED_ADMIN_PASSWORD` to a new long random value.
2. Run the migrate task once with `SEED_BREAK_GLASS=yes` (ECS → Run task → `leadpilot-ENV-migrate`, container override). It adds a Super Admin for that address, who must change the password and enrol 2FA at first sign-in. The new account is recorded in the audit log.
3. Sign in, fix the locked accounts, then disable the break-glass account (or keep it as a named second admin) and change `SEED_ADMIN_PASSWORD` in the secret.

### Data retention and erasure

Retention runs daily (Security → Settings → Retention). Erasure requests (Data requests) delete
the person's data and add them to the suppression list, which every channel checks before
sending. After a restore, erasures are applied again (above). Audit log rows are kept 24 months
and then dropped a month at a time with their partition.

### Costs

AWS Budgets emails at 80% and 100% of `monthly_budget_usd`. Staging scales to zero every day at
20:00 Pakistan time (`staging-scale.yml`); run that workflow with `up` to use it. The cost model
is in [cost-model.md](cost-model.md).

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
