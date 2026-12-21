# Phase 6 demo: hardening and launch prep

Phase 6's done-when has four parts: load targets met, the restore drill passes, docs complete,
and the production deploy. The first three can be shown on your machine (about 20 minutes);
the last needs your AWS account, and [deployment.md](deployment.md) walks through it.

Everything here runs with `DRY_RUN=true`: nothing leaves your machine.

## 0. Start

```powershell
docker compose --env-file .env -f infra/docker-compose.yml --profile app --profile fixtures up -d --build --wait
```

The stack now runs as production does: the API answers webhooks by storing them, and
`api-worker` applies them (`WEBHOOK_APPLY=queue`).

## 1. The results

Open [load-test-results.md](load-test-results.md): the targets, what was measured on 1M leads,
what the runs found and fixed, and the two near misses to recheck on staging. To run the tests
yourself, follow [tests/load/README.md](../tests/load/README.md). Generating the data takes
about 4 minutes and 2.3 GB.

## 2. Large campaign launches don't block

In the console (sign in as **campaigns@leadpilot.local**, password `SEED_DEMO_PASSWORD`):

1. Create an email campaign to any audience and launch it. The demo data is small, so it starts
   at once, as before.
2. Audiences over 5,000 companies show **launching** with a note while the worker builds the
   list, then switch to *running* by themselves. The e2e test *large audiences* shows this,
   including a campaign cancelled mid-build and one whose audience becomes empty (back to
   draft, with a notification):

```powershell
cd apps/api; pnpm exec jest -c test/jest-e2e.config.ts --runInBand test/messaging.e2e-spec.ts -t "large audiences"
```

## 3. Erasing someone who was contacted

Fixed this phase; it used to fail with a server error.

1. Run the [Phase 3 demo](phase-3-demo.md) campaign, or open **Conversations** and pick
   anyone with a conversation. Note their email.
2. **Data requests** → **Erase** with that email. The result lists contacts, conversations,
   CRM leads and campaign rows deleted.
3. **Conversations** no longer shows them; **Suppression list** shows the address with reason
   *dsr_delete*, so no channel will contact them again.

## 4. Restore drill

The dev database, backed up and restored into a copy, then checked:

```powershell
docker exec leadpilot-postgres-1 pg_dump -U leadpilot -Fc -f /tmp/demo.dump leadpilot
docker exec leadpilot-postgres-1 psql -U leadpilot -c "CREATE DATABASE leadpilot_drill"
docker exec leadpilot-postgres-1 pg_restore -U leadpilot -d leadpilot_drill --no-owner /tmp/demo.dump
cd apps/api; pnpm build
$env:DRILL_DATABASE_URL = ((Get-Content ../../.env | Select-String '^DATABASE_URL=').Line -replace '^DATABASE_URL=','' -replace '/leadpilot(\?|$)','/leadpilot_drill$1')
pnpm exec dotenv -e ../../.env -- node dist/scripts/restore-check.js
```

The report lists row counts (live and copy), encrypted values decrypted, and erasures
re-applied (the one from step 3, if the dump was taken before it). Exit code 0 is a pass.
Clean up with `docker exec leadpilot-postgres-1 psql -U leadpilot -c "DROP DATABASE leadpilot_drill"`.

## 5. A production first boot, locally

The seed now prepares a production database instead of refusing: reference data, no demo data,
and one Super Admin who must change the password at first sign-in.

```powershell
docker exec leadpilot-postgres-1 psql -U leadpilot -c "CREATE DATABASE leadpilot_prodseed"
cd apps/api
$env:DATABASE_URL = ((Get-Content ../../.env | Select-String '^DATABASE_URL=').Line -replace '^DATABASE_URL=','' -replace '/leadpilot(\?|$)','/leadpilot_prodseed$1')
pnpm exec prisma migrate deploy
$env:NODE_ENV = 'production'; $env:SEED_ADMIN_EMAIL = 'you@yourcompany.example'; $env:SEED_ADMIN_PASSWORD = '<16+ random characters>'
pnpm exec dotenv -e ../../.env -- pnpm seed
```

Run the seed twice: the second time it says the Super Admin already exists. Then remove the
variables and the database:

```powershell
Remove-Item Env:NODE_ENV, Env:SEED_ADMIN_EMAIL, Env:SEED_ADMIN_PASSWORD, Env:DATABASE_URL
docker exec leadpilot-postgres-1 psql -U leadpilot -c "DROP DATABASE leadpilot_prodseed"
```

## 6. Metrics

```powershell
cd apps/api; $env:METRICS_PORT = '9465'; $env:RUN_WORKERS = 'true'; pnpm exec dotenv -e ../../.env -- node dist/worker.js
# in another terminal
curl.exe -s localhost:9465/metrics | Select-String '^lp_'
```

You see the queue sizes, provider sends, auto-paused campaigns and the other figures the alerts in
[monitoring.md](monitoring.md) watch. Stop the compose `api-worker` first if you don't want two
workers.

## 7. The infrastructure

CI checks the Terraform on every push (job *Terraform, workflows and scripts*). To run the same
checks locally:

```powershell
docker run --rm -v ${PWD}/infra:/infra -w /infra/terraform/envs/production hashicorp/terraform:1.14 init -backend=false
docker run --rm -v ${PWD}/infra:/infra -w /infra/terraform/envs/production hashicorp/terraform:1.14 validate
docker run --rm -v ${PWD}/infra/terraform:/tf bridgecrew/checkov:3 -d /tf --config-file /tf/.checkov.yaml --compact
```

Expected: *The configuration is valid* and 0 failed Checkov checks. What it builds is in
[deployment.md](deployment.md#what-it-builds).

## 8. What's left for you

The [go-live checklist](deployment.md#6-go-live): the AWS account, the domain, SES production
access, Meta approval, the knowledge base and consent rules. Production first deploys with
`DRY_RUN` on, and goes live only when you say so.
