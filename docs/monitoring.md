# Monitoring

How LeadPilot is watched in staging and production, and how to check it locally. What to do
when an alert fires is in the [runbook](runbook.md); the alert rules are in
[infra/monitoring/alerts.yml](../infra/monitoring/alerts.yml).

## The pieces

```mermaid
flowchart LR
  subgraph ECS task
    APP[api / api-worker / extractor / agents] -- /metrics :9464 --> ADOT[ADOT sidecar]
    APP -- OTLP traces :4318 --> ADOT
  end
  ADOT -- remote write --> AMP[(Amazon Managed Prometheus)]
  ADOT -- traces --> XRAY[AWS X-Ray]
  AMP -- rules from alerts.yml --> AM[Alertmanager] --> SNS[SNS: leadpilot-ENV-alerts] --> MAIL[Email]
  AMP --> GRAF[Amazon Managed Grafana, optional]
  APP -- errors only --> SENTRY[Sentry]
  APP -- JSON logs --> CW[CloudWatch Logs]
  CWA[CloudWatch alarms: RDS, Redis, ALB] --> SNS
```

| What | Where | Kept |
|---|---|---|
| Metrics | Amazon Managed Prometheus (AMP), one workspace per environment | 150 days (AMP default) |
| Dashboards | `infra/monitoring/grafana-dashboard.json`, imported into Managed Grafana or any Grafana | – |
| Alerts | AMP rules → Alertmanager → SNS → email (`alert_email` in Terraform) | – |
| Traces | AWS X-Ray, through the OpenTelemetry collector (ADOT) | 30 days |
| Errors | Sentry (free plan), one project per service | Sentry plan |
| Logs | CloudWatch Logs `/leadpilot/ENV/SERVICE`, JSON, KMS-encrypted | 30 days staging, 90 days production |
| Infrastructure | CloudWatch alarms: RDS CPU and free storage, Redis memory, ALB 5xx | – |
| Cost | AWS Budgets per environment (`monthly_budget_usd`), alerts at 80% and 100% | – |

## Metrics

Every Node and Python service serves Prometheus metrics on `METRICS_PORT` (9464 in AWS, off
locally unless set). The ADOT sidecar in the same task scrapes them every 30 seconds.

| Metric | From | Meaning |
|---|---|---|
| `lp_http_request_duration_seconds{service,method,route,status}` | api, extractor, agents | Request time by route template (never the raw URL, so no ids or addresses) |
| `lp_provider_sends_total{channel}` | api-worker | Calls to the email or WhatsApp provider. Each send is one call; the load test compares this with the database |
| `lp_queue_jobs{queue,state}` | api-worker | Jobs per BullMQ queue (`send`, `cro`, `automation`, `provider-events`) and state |
| `lp_queue_oldest_waiting_seconds{queue}` | api-worker | Age of the oldest waiting job: the first sign of a backlog |
| `lp_campaigns_auto_paused` | api-worker | Campaigns that paused themselves (bounce, complaint, WhatsApp quality) in the last day |
| `lp_wa_numbers_not_green` | api-worker | WhatsApp numbers whose Meta quality rating isn't GREEN |
| `lp_automation_dead_runs` | api-worker | Automation runs that ran out of retries in the last day |
| `lp_cro_cost_today_usd` | api-worker | Model spend today, against the CRO daily budget |
| `lp_extraction_jobs_failed_24h` | api-worker | Failed extraction jobs in the last 24 hours |
| `process_*`, `nodejs_*` | all | CPU, memory, event-loop lag, garbage collection |

Nothing personal is in a metric label: no email addresses, phone numbers, names or ids.

## Alerts

| Alert | Fires when | Severity | Runbook |
|---|---|---|---|
| ApiErrorRateHigh | API 5xx above 1% for 10 minutes | page | [API errors](runbook.md#api-errors) |
| ApiLatencyHigh | API p95 above 800 ms for 15 minutes | warn | [Slow API](runbook.md#slow-api) |
| QueueBackingUp | Oldest waiting job over 10 minutes | page | [Queue backing up](runbook.md#queue-backing-up) |
| QueueJobsFailing | More than 20 failed jobs in an hour | warn | [Queue backing up](runbook.md#queue-backing-up) |
| CampaignAutoPaused | A campaign paused itself | warn | [A campaign paused itself](runbook.md#a-campaign-paused-itself) |
| WhatsAppQualityDropped | A WhatsApp number is YELLOW, RED or flagged | page | [A campaign paused itself](runbook.md#a-campaign-paused-itself) |
| AutomationDeadLetters | Automation runs out of retries | warn | [Automation](runbook.md#automation) |
| CroBudgetReached | The CRO agent reached today's budget | warn | [CRO agent](runbook.md#cro-agent) |
| ExtractionFailing | More than 3 extraction jobs failed in 24 hours | warn | [Extraction](runbook.md#extraction) |
| TargetDown | A service stops answering metrics scrapes for 5 minutes | page | [A service is down](runbook.md#a-service-is-down) |

"page" and "warn" both arrive by email today. To page a phone, subscribe an SMS number or a
paging service to the SNS topic.

## Errors (Sentry)

Set `SENTRY_DSN` (API, worker, extractor, agents) and `NEXT_PUBLIC_SENTRY_DSN` (browser) in
the app secret. Sentry receives errors only: no performance tracing (that is X-Ray's job), no
request bodies, headers, cookies, query strings or user details. The `beforeSend` scrubbers in
`apps/api/src/observability/instrument.ts`, `apps/web/src/lib/sentry-options.ts` and each
Python service's `observability.py` remove them, and unit tests check that they do.

## Traces

Set `OTEL_EXPORTER_OTLP_ENDPOINT` (Terraform sets `http://127.0.0.1:4318`, the sidecar) and
each service sends OpenTelemetry traces: HTTP, Postgres, Redis and outgoing calls. Traces follow
a request from the web console through the API to the agents service.

## Checking it locally

```bash
METRICS_PORT=9464 pnpm --filter @leadpilot/api start   # then
curl -s localhost:9464/metrics | grep ^lp_
```

To try the dashboard, run Prometheus and Grafana from their Docker images, point Prometheus at
`host.docker.internal:9464`, and import `infra/monitoring/grafana-dashboard.json`. Load
`alerts.yml` as a Prometheus rule file to see which alerts would fire.
