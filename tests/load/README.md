# Load tests

Phase 6 load tests against a database of about 1M leads. Results and the targets are in
[docs/load-test-results.md](../../docs/load-test-results.md).

Every run uses `DRY_RUN=true` and the mock email and WhatsApp providers, so nothing reaches a
real inbox or phone. Never point these at production.

## 1. A load database

Use a separate database (here `leadpilot_load`), never the dev or test one.

```bash
docker exec leadpilot-postgres-1 psql -U leadpilot -c "CREATE DATABASE leadpilot_load"
cd apps/api
DATABASE_URL=postgresql://leadpilot:<password>@localhost:5432/leadpilot_load \
  pnpm exec dotenv -e ../../.env -- sh -c 'pnpm exec prisma migrate deploy && pnpm seed'
DATABASE_URL=...leadpilot_load LOAD_DATA=yes LOAD_COMPANIES=1000000 \
  pnpm exec dotenv -e ../../.env -- pnpm load:generate
```

The generator prints a run id (for example `97d216`). It makes 1M companies, 1.5M contacts, a
finished campaign with 300k recipients over 90 days, 100k conversations and 2k CRM leads, and
tags every tenth company `load-tagged`. It takes about 4 minutes and 2.3 GB.

## 2. The API and the worker

Run both against the load database, with `RATE_LIMIT_PER_MINUTE` raised (every k6 user shares
one IP) and Redis on its own db number:

```bash
DATABASE_URL=...leadpilot_load REDIS_URL=redis://localhost:6379/5 RATE_LIMIT_PER_MINUTE=1000000 \
COOKIE_SECURE=false EMAIL_PROVIDER=mock WHATSAPP_PROVIDER=mock DRY_RUN=true LOG_LEVEL=warn \
WEBHOOK_APPLY=queue
```

with `RUN_WORKERS=false node dist/main.js` for the API and `node dist/worker.js` (metrics on
:9465) for the worker.

The seed gives the sending domain warm-up caps (20 an hour, 100 a day) shared by every campaign,
so the campaign scenario would send almost nothing. Raise them on the load database first, as
for a warmed-up domain:

```bash
docker exec leadpilot-postgres-1 psql -U leadpilot -d leadpilot_load \
  -c "UPDATE sending_domains SET hourly_cap = 100000, daily_cap = 1000000"
```

## 3. The scenarios

k6 runs from Docker and reaches the API at `host.docker.internal:4000` (`BASE_URL` overrides).
`LOAD_PASSWORD` is the demo password (`SEED_DEMO_PASSWORD` in `.env`); pass it as an
environment variable, never on the command line.

| Script | What it does | Target |
|---|---|---|
| `leads.js` | Lead list at 20/s (filters, sorts, pages) and exact email/phone search at 5/s | list p95 < 400 ms, search p95 < 150 ms |
| `console.js` | 50 people using the console | p95 < 500 ms, errors < 0.1% |
| `analytics.js` | Analytics overview at 2/s, mixed filters, 30 and 90 days | p95 < 1.5 s |
| `webhooks.js` | Signed Meta status webhooks at 200/s for 10 min, 10% sent twice | p95 < 200 ms, each stored once |
| `bulk-campaign.mjs` (Node) | One launch to ~145k leads (three cities) and one per city for nine more, then all ten sending at 60/min for `SEND_MINUTES` | launch request well under 60 s; lag p95 < 60 s, no duplicate sends |
| `pnpm load:automation` (apps/api, after `pnpm build`) | No-reply sweep over 100k conversations; a time rule over the tagged leads | sweep < 60 s; every matching lead reached |

```bash
docker run --rm -e LOAD_PASSWORD -e LOAD_RUN=97d216 -v "$PWD/tests/load:/scripts" grafana/k6 run /scripts/leads.js
docker run --rm -e META_APP_SECRET -e WEBHOOK_RUN=wh1 -v "$PWD/tests/load:/scripts" grafana/k6 run /scripts/webhooks.js
LOAD_PASSWORD=... node tests/load/bulk-campaign.mjs
```

`DURATION`, `RATE` and `VUS` shorten or change a run.

## 4. Checks after a run

- Webhooks: `psql -v run=<WEBHOOK_RUN> -f tests/load/check-webhooks.sql`. `stored` must equal
  k6's `iterations` (retries add nothing) and `errors` must be 0.
- Campaigns: `psql -v run=<CAMPAIGN_RUN> -f tests/load/check-campaigns.sql`. `sent` must equal
  the growth of `lp_provider_sends_total{channel="email"}` on the worker's `/metrics` over the
  run, and `duplicate_provider_ids` must be 0.

- Automation: the script prints a JSON report. Every company tagged `load-tagged` (and not
  `do_not_contact`) must have exactly one run of the time rule.

## 5. Restore drill (local)

```bash
docker exec leadpilot-postgres-1 pg_dump -U leadpilot -Fc -Z 1 -f /tmp/drill.dump leadpilot_load
docker exec leadpilot-postgres-1 psql -U leadpilot -c "CREATE DATABASE leadpilot_drill"
docker exec leadpilot-postgres-1 pg_restore -U leadpilot -d leadpilot_drill -j 6 --no-owner /tmp/drill.dump
cd apps/api && DATABASE_URL=...leadpilot_load DRILL_DATABASE_URL=...leadpilot_drill \
  pnpm exec dotenv -e ../../.env -- node dist/scripts/restore-check.js
```

Exit code 0 is a pass. In AWS, `infra/scripts/restore-drill.sh` does the same with a
point-in-time restore.

Afterwards, empty the load Redis db (`redis-cli -n 5 FLUSHDB`) and drop the database when you
no longer need it.
