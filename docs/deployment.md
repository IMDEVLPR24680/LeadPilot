# Deployment guide

From an empty AWS account to staging and production. Day-to-day operations (alerts, rollback,
restores, rotating secrets) are in the [runbook](runbook.md#production-operations-aws).

**Decisions behind this** (Phase 6 plan): AWS eu-west-1 (Ireland), staging and production as
separate stacks in one new account, Terraform, managed Prometheus/Grafana plus Sentry, and
production first deployed with `DRY_RUN=true`. Nothing reaches a real inbox or phone until
the [go-live checklist](#6-go-live) is done and you switch `DRY_RUN` off.

## What it builds

```mermaid
flowchart LR
  U[Browser] --> CF[CloudFront + AWS WAF]
  P[SES / Meta webhooks] --> CF
  CF -- VPC origin --> ALB[Internal ALB]
  subgraph VPC eu-west-1, private subnets in 2 AZs
    ALB --> WEB[web :3000]
    ALB -- /api/* --> API[api :4000]
    WEB --> API
    API --> PG[(RDS PostgreSQL 17)]
    API --> RD[(ElastiCache Redis, TLS)]
    W[api-worker] --> PG
    W --> RD
    API -- Service Connect --> EX[extractor :8001] & AG[agents :8002]
    EXW[extractor-worker] --> RD
  end
  W -- NAT --> OUT[SES · Meta · Anthropic · Google Places]
  SM[Secrets Manager] -. at task start .-> API & W & EX & AG
  BK[AWS Backup] -. weekly copy .-> FR[(eu-central-1 vault)]
```

| Piece | Staging | Production |
|---|---|---|
| ECS Fargate tasks | 1 each; scaled to zero daily | web and api 2 (autoscale to 4 on CPU), others 1 |
| RDS PostgreSQL 17 | single-AZ, `db.t4g.small` | Multi-AZ, `db.t4g.small` to start (`db_instance_class`), deletion protection, final snapshot |
| Backups | point-in-time 14 days | point-in-time 14 days + weekly copy to eu-central-1, 5 weeks |
| Domain | the CloudFront address is fine | **required** (`domain_name`) |
| Budget alert | $150/month | $400/month |

Everything is encrypted at rest (KMS) and in transit (TLS to CloudFront, the database
(`rds.force_ssl`) and Redis). The ALB only accepts CloudFront; tasks have no public address.

## 1. Before you start (owner)

Only you can do these:

1. **Create the AWS account** with your payment details. Turn on MFA for the root user, then
   stop using root: create an administrator in IAM Identity Center and sign in as that user.
2. **Install** the AWS CLI v2 and Terraform 1.14 or newer, and sign the CLI in
   (`aws configure sso`).
3. **Domain** (production): a domain or subdomain for the console, for example
   `leads.yourcompany.com`, with its DNS in a Route 53 hosted zone in this account (moving
   only a subdomain to Route 53 is enough).
4. An **email address for alerts**. You will confirm the SNS subscription from that inbox.

## 2. Bootstrap (once per account)

```bash
cd infra/terraform/bootstrap
terraform init
terraform apply          # creates the state bucket, ECR repositories, GitHub deploy role
terraform output         # note state_bucket, deploy_role_arn, ecr_registry
```

The bootstrap's own state is a local file. Keep it (a password manager or a private bucket),
or move it into the new bucket: add a `backend "s3"` block with
`key = "leadpilot/bootstrap.tfstate"` and run `terraform init -migrate-state`.

In GitHub (Settings → Secrets and variables → Actions → Variables):

| Variable | Value |
|---|---|
| `AWS_DEPLOY_ROLE_ARN` | `deploy_role_arn` from the output |
| `ECR_REGISTRY` | `ecr_registry` from the output |

And under Settings → Environments, create `staging` and `production`, each with a variable
`APP_URL` (filled in after step 3). Give `production` a required reviewer: every production
deploy then waits for that person's approval.

Until `AWS_DEPLOY_ROLE_ARN` is set, the Deploy workflow is skipped and CI stays green.

## 3. Staging

```bash
cd infra/terraform/envs/staging
cp terraform.tfvars.example terraform.tfvars     # fill in ecr_registry and alert_email
terraform init -backend-config="bucket=<state_bucket>"
terraform apply                                  # about 20 minutes (RDS, ElastiCache, CloudFront)
terraform output url                             # the CloudFront address
```

Then fill the application secret (generated on your machine; nothing is printed):

```bash
node infra/scripts/init-secrets.mjs staging
```

In the AWS console (Secrets Manager → `leadpilot/staging/app` → Retrieve secret value → Edit),
set `SEED_ADMIN_EMAIL` to your address. The generated `SEED_ADMIN_PASSWORD` is there too: it is
the first sign-in password and must be changed at that sign-in.

Set the `staging` environment's `APP_URL` in GitHub to the `url` output, then deploy: Actions →
Deploy → Run workflow → `staging`. The workflow builds the five images, runs the migrate task
(migrations, audit triggers and the production seed: roles, permissions, industries and the
first Super Admin), updates every service and checks `/api/v1/health/ready` through CloudFront.

Open the URL, sign in with `SEED_ADMIN_EMAIL` and the generated password, set a new password,
enrol 2FA, and confirm the alert subscription email.

Once the API is up, have SNS send the SES events subscription again so the API can confirm it.
On the first apply the API wasn't there to answer, and without the subscription bounces and
complaints never arrive (no suppression, no auto-pause):

```bash
terraform apply -replace=module.leadpilot.aws_sns_topic_subscription.ses_webhook
aws sns list-subscriptions-by-topic --topic-arn "$(terraform output -raw ses_events_topic)" \
  --query 'Subscriptions[].SubscriptionArn'    # an ARN, not "PendingConfirmation"
```

From now on, every commit on `main` that passes CI deploys to staging by itself.

## 4. Production

The same steps in `infra/terraform/envs/production`, with `domain_name` and `route53_zone_id`
set in `terraform.tfvars` (Terraform refuses production without a domain). It creates the
certificates and DNS records itself. Then:

```bash
node infra/scripts/init-secrets.mjs production
```

set `SEED_ADMIN_EMAIL` in `leadpilot/production/app`, set the `production` environment's
`APP_URL` (`https://` + your domain), and release:

```bash
git tag v1.0.0 && git push origin v1.0.0
```

The tag deploys to production after the required reviewer approves it in GitHub. Production
starts with `DRY_RUN=true`. Then confirm the SES events subscription as in staging (the
`-replace` step above).

## 5. After the first deploy

- **Restore drill:** run `ENV=staging ./infra/scripts/restore-drill.sh` once now, then monthly
  ([runbook](runbook.md#restore-drill-monthly)).
- **Switch-over rehearsal:** once in staging, follow [Restoring for real](runbook.md#restoring-for-real)
  through step 4, so the steps are proven before production holds real data.
- **Load test on staging** (optional, about $10–30): run the staging scale workflow with `up`,
  generate the load data against staging's database from a one-off task, and run the scenarios
  in [tests/load](../tests/load/README.md) with `BASE_URL` set to the staging URL.
- **Grafana** (optional): set `enable_managed_grafana = true`. Managed Grafana needs IAM
  Identity Center users; import `infra/monitoring/grafana-dashboard.json`.
- **Sentry** (optional): create a free Sentry organisation, then set `sentry_dsn` in tfvars and
  `NEXT_PUBLIC_SENTRY_DSN` in the GitHub environment.

## 6. Go live

Production sends nothing real until you set `dry_run = false` and apply. Do that only when
every item is done:

| # | Item | Where |
|---|---|---|
| 1 | Sending identity: sender name, company name, **physical postal address** (in every email by law) | Sending settings |
| 2 | Sending domain verified in SES with SPF, DKIM and DMARC; the launch check shows it green; the SES events subscription confirmed (§3) | SES console + Sending settings |
| 3 | SES production access granted (out of the sandbox) | SES console → Account dashboard → Request production access |
| 4 | Meta Business verification, a WhatsApp business number, the follow-up template approved | Meta Business Manager; [whatsapp-integration.md](whatsapp-integration.md) |
| 5 | `META_ACCESS_TOKEN`, `META_APP_SECRET`, `META_VERIFY_TOKEN` in the app secret; the webhook URL `https://DOMAIN/api/v1/webhooks/whatsapp` set in Meta | Secrets Manager, Meta |
| 6 | `ANTHROPIC_API_KEY` (with a monthly spend limit at Anthropic) and `GOOGLE_PLACES_API_KEY` | Secrets Manager |
| 7 | The knowledge base: your real services, FAQs, price ranges and links; the placeholders deleted; each item approved | CRO agent → Knowledge base |
| 8 | Country consent rules checked by someone you trust for your target countries | Sending settings → Consent rules |
| 9 | Real providers set in `terraform.tfvars` `extra_env` (see the example file): WhatsApp `meta` with `META_WABA_ID`, the agents' `LLM_PROVIDER = "anthropic"`, the extractor's `PLACES_MODE = "live"`. Email already uses SES in AWS | Terraform |
| 10 | Restore drill passed in production; switch-over rehearsed in staging | runbook |
| 11 | A pilot audience chosen: one industry, one city, a few hundred leads | Campaigns |

Then:

```bash
cd infra/terraform/envs/production
# terraform.tfvars: dry_run = false (and extra_env from item 9)
terraform apply
```

and run the Deploy workflow for production so the tasks restart with the new value. Start with
the pilot campaign at a low throttle and watch bounces, complaints and replies for a few days
before widening the audience.

## Costs

About $270–390 a month for production (Multi-AZ database, two web and API tasks, the NAT
gateway) and $15–30 for monitoring. Staging costs about $105–160 even when scaled to zero
overnight, because the NAT gateway, Redis and the database keep running; destroy it between uses
to save that. The breakdown is in [cost-model.md](cost-model.md). AWS Budgets emails at 80% and
100% of each environment's budget ($400 production, $150 staging).

## Tearing down

Staging: `terraform destroy` in `envs/staging`. Production's database has deletion protection
and keeps a final snapshot: turn deletion protection off in the RDS console deliberately first. The
state bucket and ECR repositories (bootstrap) are kept until you destroy the bootstrap too.
