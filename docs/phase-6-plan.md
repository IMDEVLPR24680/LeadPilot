# LeadPilot: Phase 6 (Hardening + Launch) plan

Status: **approved 2026-12-20 ("Go, recommended") and built.** Results: [load-test-results.md](load-test-results.md). What's left is yours: the AWS account and the [go-live checklist](deployment.md#6-go-live).

Differences from this plan, found while building:
- **Campaign launch is asynchronous** for audiences over 5,000 companies: a 145k launch took 91 s in one request, past the 60 s timeouts in front of the API.
- **Webhooks are applied by the worker** in staging and production (`WEBHOOK_APPLY=queue`).
- **Erasure was broken** for anyone who had been contacted (found by the restore drill), and is fixed.
- **SES events are wired in Terraform** (configuration set, SNS topic, subscription), which this plan didn't list; without them bounces and complaints never arrive.
- **Production seeds reference data and the first Super Admin**: the seed used to refuse production, which would have left it without roles.
- **Staging costs more than §8 says** (about $105–160 a month, not 40–80): the NAT gateway, Redis and the database keep running when the tasks scale to zero. See [cost-model.md](cost-model.md).
- **Two targets are near misses locally**: webhooks p95 1.22 s (target 200 ms; nothing lost) and analytics p95 1.61 s (target 1.5 s). Rerun on staging.

Done when (from the brief): the load-test targets are met, the restore drill passes, the docs are complete, and the production deploy is done.

What earlier phases give us:
- A working platform in docker-compose: API, worker, web, extractor, agents, Postgres and Redis.
- CI with 7 jobs: lint and unit tests, API e2e, Playwright, Python, dependency and secret scanning, and image builds with Trivy.
- Encrypted PII columns and an audit row for every write.
- `DRY_RUN` and mock providers for every external service.

What's missing for production:
- Somewhere to run (AWS) and a way to deploy there.
- Proof that it holds up at the brief's scale.
- Backups, WAF, monitoring, and the remaining docs.

Your real volume is about 100 leads a month. The brief asks to prove the system "toward 1M leads and bulk sends", so the load tests run at that scale, but production is sized for your volume and can grow.

## 1. Decisions I need from you

### 1.1 AWS region

| Option | For | Against |
|---|---|---|
| **A. eu-west-1, Ireland (recommended)** | Keeps EU leads' data in the EU, which makes GDPR transfers simpler for "most countries". Every service we need is there, including SES. | About 120 ms from Karachi. The console feels fine; you won't notice it. |
| B. ap-south-1, Mumbai | About 30–40 ms from Karachi; slightly cheaper | EU personal data leaves the EU (needs standard contractual clauses) |
| C. me-central-1, UAE | Close to Pakistan and the Gulf | Fewer services and higher prices; check SES availability before choosing |

### 1.2 Environments

- **A. Staging and production in the one new AWS account, separated by name, network and permissions (recommended).** Simplest to run. Staging is scaled to zero when it isn't needed.
- B. Two AWS accounts under AWS Organizations. Stronger isolation and separate bills, but more setup and two sets of access to manage.

### 1.3 Infrastructure as code

**Terraform (recommended)** or AWS CDK. The brief allows either. Terraform is more widely known, which matters if someone else maintains this later.

### 1.4 Monitoring

The brief fixes OpenTelemetry, Prometheus, Grafana and Sentry. The question is where they run.

- **A. Amazon Managed Service for Prometheus + Amazon Managed Grafana + Sentry's hosted free plan (recommended).** Nothing to patch or back up; it costs about $15–30 a month at this size. Sentry has personal data scrubbing switched on, and the API already never logs message bodies.
- B. Prometheus and Grafana self-hosted on ECS. Cheaper fixed cost, but we look after their storage, upgrades and access.
- C. Grafana Cloud's free tier. Cheapest, but metrics leave AWS for a third party.

### 1.5 Load-test targets

These are measured on staging, sized like production plus one step, with `DRY_RUN=true` and the mock providers. No real email or WhatsApp is sent and nothing is paid per message.

| Scenario | Data | Target |
|---|---|---|
| Lead table: list, filter, search | 1M companies, 1.5M contacts (synthetic, `.example` domains) | p95 < 400 ms at 20 requests/s; search by email or phone p95 < 150 ms |
| Bulk email campaign | 100,000 recipients | Sends at the configured throttle without falling behind (queue lag p95 < 60 s); **zero duplicate sends**; suppression checked for every recipient |
| Provider webhooks (SES, Meta) | 200 events/s for 10 minutes | p95 < 200 ms; zero events lost or double-counted |
| Console users | 50 concurrent users, mixed pages | p95 < 500 ms; error rate < 0.1 % |
| Automation | "No reply" sweep over 100,000 conversations; a scheduled rule over 1M leads | Sweep < 60 s; the scheduled rule reaches every matching lead within its window (batched, not 500 per tick) |
| Analytics | 1M leads, 90-day range | Overview p95 < 1.5 s |

Recommended: these numbers. Tell me if you want them higher or lower.

### 1.6 Backups and restore

**Recommended:**
- RDS automated backups with point-in-time restore, kept 14 days.
- A weekly snapshot copied to a second region, kept 5 weeks.
- A monthly restore drill: a script restores the latest backup to a temporary database, runs checks, reports the times, then deletes it.
- Targets: at most 5 minutes of lost data (RPO) and back in service within 1 hour (RTO).

GDPR: an erased person can still be in a backup until it expires. Erasures are logged as suppression and data-request records, so after any restore we re-apply them. The drill checks this too.

### 1.7 Going live

**Recommended:**
1. Deploy production with `DRY_RUN=true`. Nothing is sent.
2. Switch it off only after the pre-launch checklist (§6) is complete and you say "go live".
3. Start with a small pilot: one email campaign to about 20 leads. Watch bounces, complaints and replies for a week before anything larger.

### 1.8 Domain

I need the domain you'll use, for:
- the console, for example `app.yourdomain.com`;
- the sending domain, for example `mail.yourdomain.com`;
- HTTPS certificates.

If you don't have one yet, staging can run on the AWS-provided address, but production can't launch without a domain.

## 2. AWS architecture

```mermaid
flowchart LR
  U[Users, SES/SNS, Meta webhooks] --> CF[CloudFront + AWS WAF + ACM certificate]
  CF --> ALB[Application Load Balancer]
  subgraph VPC [VPC, 2 availability zones]
    ALB --> WEB[ECS Fargate: web]
    ALB --> API[ECS Fargate: api]
    WRK[ECS: api-worker] --- API
    EXT[ECS: extractor + worker]
    AG[ECS: agents]
    API --> RDS[(RDS PostgreSQL 17, encrypted, Multi-AZ in prod)]
    API --> RED[(ElastiCache Redis, encrypted)]
    NAT[NAT gateway]
  end
  EXT --> NAT --> NET[Company websites, Google Places, Anthropic, Meta, SES]
  AG --> NAT
  SM[Secrets Manager + KMS] --> API
  API -.logs, metrics, traces.-> MON[CloudWatch / Prometheus / Grafana / Sentry]
```

- **Network.** Only CloudFront is public. The load balancer accepts traffic from CloudFront only. Every container, the database and Redis are in private subnets. Outbound internet (crawling, the Anthropic API, Meta, SES) goes through one NAT gateway.
- **WAF on CloudFront:**
  - AWS managed rules: common attacks, known bad inputs, IP reputation.
  - A per-IP rate limit, with a tighter one on sign-in.
  - Webhook paths are kept out of the browser-oriented rules; they are already protected by signature checks.
  - AWS Shield Standard (DDoS) comes with CloudFront.
- **Secrets.**
  - Every key in Secrets Manager, injected into containers at start; none in images or Terraform state.
  - KMS keys for RDS, Redis, S3 and the secrets.
  - Field encryption keys stay separate from the database.
- **Data.**
  - RDS encrypted at rest; TLS from the app to RDS and to Redis.
  - S3 (encrypted, private) for load balancer and CloudFront logs, data-subject exports and backup copies.
- **Deploys.** GitHub Actions signs in to AWS through OIDC, so no AWS keys are stored in GitHub. The pipeline:
  1. builds the images and pushes them to ECR;
  2. runs the migration as a one-off ECS task;
  3. rolls out the services.
  - `main` deploys to staging automatically.
  - Production deploys from a release tag, after your approval in GitHub (a protected "production" environment).
  - Rollback means redeploying the previous image tag.

## 3. Scale and reliability fixes in the code

Found while building Phases 2–5; the load tests will confirm or add to them.

- **Running more than one instance.**
  - Rate limits move to Redis storage (they are in memory today).
  - Every timer loop (dispatcher, automation feeders, CRO retries, analytics roll-up) takes a Redis lock, so only one worker runs each loop at a time. Today two workers would both run them; the unique keys stop double sends, but the work is wasted.
- **Scheduled rules** process every matching lead in batches, instead of at most 500 per tick.
- **Analytics totals** read from daily roll-up tables for closed days, and count live only for today.
- **Lead table.**
  - Keyset pagination for deep pages.
  - Estimated totals above 10,000 rows.
  - Streamed CSV export.
  - New indexes as the load tests show they are needed.
- **Partitioning.** `audit_logs` is partitioned by month. It is append-only and the largest table over time, and monthly partitions make retention a cheap drop.
  - Other log tables (`provider_events`, `automation_events`) get retention jobs instead. Their duplicate-detection keys can't include a date, which partitioning would need.
  - 1M companies and contacts don't need partitioning in Postgres; they need the right indexes.
- **Retention defaults:**
  - processed automation events, 30 days;
  - provider webhook payloads, 90 days;
  - audit logs, 24 months.
  - All can be changed in settings, and lead retention from Phase 2 still applies.
- **Graceful shutdown.** Workers finish or return their current job when ECS stops them, so a deploy never half-sends.
- **Health checks.** The API and worker report database and Redis health, plus queue depth, to the load balancer and to monitoring.

## 4. Monitoring

- **Logs.** Structured JSON from every service goes to CloudWatch Logs, with personal data redacted (already the case in the API).
- **Traces.** OpenTelemetry follows a request across web, API, the database, Redis, BullMQ jobs, the extractor and the agents.
- **Metrics.** Requests, errors, latency, queue depth and age, send rates, bounce and complaint rates, WhatsApp quality rating, CRO cost per day, extraction success rate and automation failures. Prometheus scrapes them and Grafana shows them.
- **Alerts** (by email to you, or to Slack if you prefer):
  - API error rate or latency over target;
  - a queue backing up;
  - a campaign auto-paused;
  - WhatsApp quality dropping;
  - automation dead letters;
  - CRO daily budget reached;
  - a backup or restore drill failing;
  - an AWS cost budget passed.
- **Errors.** Sentry gets errors from web, API and the Python services, with personal data scrubbed.

## 5. Tests and checks

- **k6 scripts** for every scenario in §1.5, under `tests/load/`. A synthetic data generator fills staging with 1M fake companies (all addresses on `.example` domains, so nothing is real or deliverable). Results are written to `docs/load-test-results.md`.
- **Restore drill script.** Restores, checks row counts and that encrypted fields decrypt, re-applies erasures, and records the RPO/RTO reached. It runs monthly and on demand.
- **CI additions:**
  - `terraform fmt` and `validate`, tflint and Checkov (infrastructure security checks);
  - an OpenAPI drift check (the committed spec must match the code);
  - a smoke test against staging after each deploy.
- Unit and e2e tests for the Redis locks, batched scheduled rules, roll-up totals and retention jobs.

## 6. Pre-launch checklist (things only you can provide or do)

Collected from Phases 3–5; none of these block building Phase 6, only switching `DRY_RUN` off.

1. **AWS account.**
   - Create it with your payment details (I can't do this for you).
   - Turn on MFA for the root user and set a budget alarm.
   - Run a one-time bootstrap step I'll script, which creates the GitHub deploy role.
2. **Domain** (§1.8): add the DNS records Terraform outputs.
3. **Sending identity:**
   - sender name, company name, physical postal address (required in every email);
   - the sending domain verified in SES with SPF, DKIM and DMARC.
4. **SES production access:** AWS reviews a short request; I'll draft the text.
5. **WhatsApp:**
   - Meta Business verification;
   - a WhatsApp business number;
   - the follow-up template submitted and approved.
6. **Knowledge base for the CRO agent:** your real services, FAQs, price ranges and links, replacing the placeholders.
7. **Country consent rules** checked by someone you trust for your target countries.
8. **API keys:** Anthropic (with a monthly spend limit) and Google Places. Both are stored in Secrets Manager, never in chat or code.

## 7. Docs (brief §10)

| Doc | State after P6 |
|---|---|
| Architecture diagram | Add the AWS view |
| WhatsApp integration design | Done in P3; add production setup steps |
| Security architecture | AWS controls; the §7 checklist fully "Done" |
| Phase timeline | New: `docs/timeline.md` |
| Third-party cost model | Updated with real AWS prices for the chosen region, the NAT gateway (missing today, about $35/month), monitoring, and staging |
| Maintenance runbook | Production sections: deploys, rollback, scaling, restore, rotating secrets, alerts |
| Deployment guide | New: `docs/deployment.md`, from an empty AWS account to production |
| Admin manual | New: `docs/admin-manual.md`, one guide per console page for admins and managers |
| OpenAPI spec | Exported to `docs/openapi.json` and checked in CI |
| Load-test results and restore drill | New: `docs/load-test-results.md` |

## 8. Cost

Approximate monthly figures; I'll confirm them with the AWS Pricing Calculator for the chosen region.

| Item | Monthly |
|---|---|
| Production (§2, small tasks, Multi-AZ database) | about 260–370, including the NAT gateway |
| Staging, scaled to zero when idle | about 40–80 |
| Monitoring (§1.4 A) | about 15–30 |
| Load-test days (staging scaled up for a day or two) | about 10–30 once |

Message, email and AI costs are unchanged from [cost-model.md](cost-model.md).

## 9. Not in this phase

- External CRM adapters (HubSpot, Zoho, Salesforce): not chosen in P4.
- Auto-scaling beyond a simple CPU and queue-depth rule. Your volume doesn't need it yet; the setting is there to raise.
- Multi-region failover. The weekly cross-region snapshot covers losing a region, at a slower RTO.

## 10. What I need from you

1. Region: **eu-west-1** or another (§1.1).
2. Environments: **one account** or two (§1.2).
3. **Terraform** or CDK (§1.3).
4. Monitoring: **managed + Sentry** (A), self-hosted (B) or Grafana Cloud (C) (§1.4).
5. Load-test targets: **as proposed** or your numbers (§1.5).
6. Backups: **as proposed** or your retention (§1.6).
7. Go-live: **deploy dry-run first, then a pilot on your "go live"** (§1.7).
8. Your domain, or "later" (§1.8).
9. Your "go".
