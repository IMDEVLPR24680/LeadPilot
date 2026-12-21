# Load-test results and restore drills

Phase 6 targets (plan §1.5) measured on a local machine, before any AWS account exists. Rerun
them on staging once it is up ([deployment.md §5](deployment.md#5-after-the-first-deploy)); the
scripts and checks are in [tests/load](../tests/load/README.md).

## Setup

- **Machine:** one 12-core Windows laptop running everything at once: k6, PostgreSQL 17 and
  Redis in Docker, the API and the worker. Production gets separate tasks and a managed
  database, so these numbers are a floor rather than a forecast.
- **Data:** `pnpm load:generate` made 1,010,024 companies and 1,515,024 contacts in a separate
  database, plus 107,489 conversations and 118,604 messages. The database is 3.1 GB.
- **Mode:** mock providers and `DRY_RUN=true`; the API and worker as separate processes, as in
  production, with `WEBHOOK_APPLY=queue`.
- **Date:** 20 December 2026.

## Results

| Scenario | Target | Result | Met |
|---|---|---|---|
| Lead list, 25 requests/s for 3 min | p95 < 400 ms | p95 **101 ms** (median 17 ms), 0 of 4,502 failed | Yes |
| Exact email / phone search | p95 < 150 ms | p95 **22 ms** | Yes |
| 50 console users for 3 min | p95 < 500 ms, errors < 0.1% | p95 **122 ms**, 0 of 3,547 failed | Yes |
| 10 campaigns, 560,862 recipients, 12 min | queue lag p95 < 60 s, no duplicates | lag p95 **21.5 s** (max 25.7 s), **0 duplicates**; 7,200 sent = 7,200 provider calls | Yes |
| Launching a 145k-recipient campaign | under the 60 s proxy timeout | request **4.0 s**; the worker builds the list in 106 s | Yes, after a fix |
| No-reply sweep over 107k conversations | < 60 s | **27.4 s** for 89,952 runs; repeat sweep 3.0 s | Yes, after a fix |
| Time rule over 93,424 matching leads | every lead, within its window | **every lead exactly once**, 4 ticks, 172 s (544 leads/s) | Yes, after a fix |
| Webhooks, 200/s for 10 min | p95 < 200 ms, nothing lost or double-counted | p95 **1.22 s** (median 20 ms); 118,892 stored = 118,892 sent, 0 unprocessed, 0 errors | Correctness yes, latency **no** |
| Analytics, 90 days, mixed filters | p95 < 1.5 s | p95 **1.61 s** (median 8 ms) | **Near miss** |

### What the runs found and what changed

| Finding | Fix |
|---|---|
| The lead-list count read up to 10,000 rows on every page; under load requests waited for database connections (p95 19 s) | Exact count, cached in Redis for 60 s when it is 5,000 or more |
| City filters were case-insensitive (`ILIKE`) and scanned the table | Matching against the city's spelling variants uses the index (53 ms → 1 ms) |
| Analytics failed 27% of requests: PostgreSQL ran out of shared memory for parallel queries | Docker's `/dev/shm` raised to 512 MB (RDS isn't affected); 13 count queries merged into one, results cached for 60 s, identical requests share one computation |
| Applying webhooks inside the request made the API CPU-bound (p95 2.14 s) | `WEBHOOK_APPLY=queue`: the request stores the event and the worker applies it (median 210 ms → 20 ms) |
| A 145k-recipient launch took 91 s in one request, past the load balancer's and CloudFront's 60 s | Audiences over 5,000 companies are built by the worker while the campaign shows *launching* |
| Automation runs were created one at a time, about 50 a second | Conditions checked 16 at a time, one insert and one queue call per page |
| Seeded domain caps (20 an hour, warm-up) held every campaign back | Correct behaviour; the load database's caps were raised as for a warmed-up domain |

### Not met yet

- **Webhooks p95 1.22 s.** Every event was stored once and applied once, so nothing is lost; the
  slow tail comes from pauses of a few seconds in the single API process (at warm-up and once
  mid-run), with the database idle. Production runs two API tasks behind the load balancer.
  Rerun on staging before deciding on more work.
- **Analytics p95 1.61 s.** Cached figures return in milliseconds; the tail is the first request
  for a new filter: an industry-filtered 90-day overview takes about 1.6 s uncached (0.5 s
  without the industry filter). Options if staging confirms it: a daily rollup table, or a
  read replica.
- **Not covered:** SES webhooks (only Meta's were load-tested), WhatsApp campaign sending at
  volume, and anything over the network. The per-campaign throttle tops out at 60 a minute and
  10,000 a day by design, so a 100k campaign takes days to send, not minutes.

## Restore drills

| Date | Where | Data | Restore | Check | Result |
|---|---|---|---|---|---|
| 2026-12-20 | Local (pg_dump / pg_restore) | 3.1 GB, 1.01M companies | dump 25 s + restore 34 s | 4 s | **Pass**: 9 tables equal, 400 of 400 encrypted values decrypt, an erasure made after the backup re-applied |

The local drill doesn't test AWS (point-in-time restore, a new instance, Secrets Manager); the
first staging drill does. Paste each `restore-drill.sh` report here.

The first local drill found two bugs, both fixed:

1. **Erasing anyone who had ever been contacted failed** (a foreign-key error), both in the
   drill and in the live *Data requests* page. The earlier test erased a lead nobody had
   contacted. Erasure now deletes the person's conversations (with messages and
   qualifications), CRM leads (with notes) and campaign recipient rows, then the contact, in one
   transaction; a regression test erases a contacted person.
2. **The check failed when a small table was empty in the copy**, such as one suppression added
   after the backup. Only a difference beyond 50 rows or 5% fails it now.
