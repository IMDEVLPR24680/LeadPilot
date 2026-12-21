# LeadPilot architecture

Status: all six phases built. The AWS deployment is in [deployment.md](deployment.md), monitoring in [monitoring.md](monitoring.md).

## System overview

```mermaid
flowchart LR
  subgraph Browser
    UI[Admin console<br/>Next.js 15]
  end

  subgraph Edge["AWS edge (P6)"]
    CF[CloudFront + WAF]
  end

  subgraph App["Application (ECS in prod, docker compose locally)"]
    WEB[web<br/>Next.js server<br/>proxies /api/v1]
    API[api<br/>NestJS + Prisma<br/>auth · RBAC · audit]
    EXT[extractor<br/>FastAPI + Celery worker<br/>Scrapy crawler]
    AG[agents<br/>FastAPI · CRO agent · P4]
    WK[send workers<br/>BullMQ · P3+]
  end

  subgraph Data
    PG[(PostgreSQL 17)]
    RD[(Redis)]
  end

  subgraph External["External providers (mocked in dev, DRY_RUN)"]
    SRC[Licensed data APIs<br/>polite crawler]
    MAIL[SES / SendGrid / Mailgun]
    WA[WhatsApp Cloud API]
    LLM[Anthropic / OpenAI / Ollama]
    CRM[HubSpot / Zoho / Salesforce]
  end

  UI --> CF --> WEB --> API
  API --> PG
  API --> RD
  API --> EXT
  EXT -- /internal --> API
  EXT -- /classify --> AG
  EXT --> RD
  WK --> RD
  EXT --> SRC
  WK --> MAIL
  WK --> WA
  AG --> LLM
  API --> CRM
  MAIL -. webhooks .-> API
  WA -. webhooks .-> API
```

## Lead pipeline (target)

```mermaid
flowchart LR
  S[Sources] --> X[Extraction agent] --> DB[(Categorised DB)]
  DB --> E[Email agent] & W[WhatsApp agent]
  E & W --> C[CRO agent<br/>qualify]
  C -->|score ≥ 70 + explicit interest| H[CRM handover] --> ST[Staff]
  C -->|unsure, pricing, complaint| ESC[Human escalation]
```

## Extraction (Phase 2)

```mermaid
sequenceDiagram
  participant UI as Console
  participant A as api
  participant X as extractor (FastAPI)
  participant Q as Redis / Celery
  participant W as worker (Scrapy subprocess)
  participant G as Google Places
  participant S as Company websites
  participant AG as agents (/classify)
  UI->>A: POST /extraction-jobs (or the scheduler, by cron)
  A->>X: POST /jobs/{id}/run (service token)
  X->>Q: enqueue
  Q->>W: run job
  W->>A: GET /internal/jobs/{id}, industries, known places
  W->>G: Text Search (fields: place id + website only)
  W->>S: robots.txt, home page, ≤4 contact pages (polite, 1 req/domain)
  W->>W: extract, normalise, keyword categorisation
  W->>AG: classify when confidence < 0.7
  W->>A: POST /internal/ingest (batches of 10)
  A->>A: dedupe hash, merge, audit, review queue
  W->>A: PATCH /internal/jobs/{id} (stats, cursor)
  Note over W,A: CAPTCHA on a directory → POST /internal/sources/{id}/blocked → notify admins
```

Dedupe key: SHA-256 of the registrable domain, or of normalised name + E.164 phone + city when there is no website. A merge keeps the newest non-empty value for each field, except fields an admin edited by hand.

## Messaging (Phase 3)

```mermaid
flowchart LR
  UI[Console: templates, campaigns, inbox] --> API
  API -->|launch: build recipients| DB[(Postgres)]
  W[api-worker: dispatcher every 15s] -->|claim within throttle and caps| DB
  W -->|jobs| Q[(Redis / BullMQ send)]
  Q --> S[send service]
  S -->|suppression + consent recheck| DB
  S -->|personalise line| AG[agents /personalise]
  S --> E[Email adapter: SES / SMTP / mock]
  S --> WA[WhatsApp adapter: Meta / mock]
  SES[SES → SNS] -->|signed| WH[webhooks]
  META[Meta] -->|signed| WH
  PUB[public: pixel, click, unsubscribe] --> EV
  WH --> EV[events: store once, apply, retry]
  EV --> DB
  EV -->|bounce/complaint| AP[auto-pause]
  EV -->|inbound| CONV[conversations, 24h window]
```

- Recipients are fixed at launch (one per company), with a per-recipient tracking token. Audiences over 5,000 companies are built by the worker while the campaign is *launching* (P6), so the request stays well under the load balancer's 60 s.
- The dispatcher runs under a Redis lock, so several workers don't double-send; each recipient is claimed with a conditional update before it is queued.
- Provider events are stored before they are applied; failures are retried by the worker and admins are told after five tries. With `WEBHOOK_APPLY=queue` (staging and production) the request only stores the event and the worker applies it from the `provider-events` queue; the dispatcher picks up any event left unapplied after 15 minutes.
- See [whatsapp-integration.md](whatsapp-integration.md) for the WhatsApp flow and [cost-model.md](cost-model.md) for costs.

## CRO agent and CRM (Phase 4)

```mermaid
flowchart LR
  EV[events: inbound email / WhatsApp] -->|not an opt-out| CQ[(Redis / BullMQ cro, delayed)]
  CQ --> R[api-worker: CRO runner]
  R -->|checks before: mode, suppression, escalation words, budget, 24h window| DB[(Postgres)]
  R -->|history, lead, approved knowledge, playbook| AG[agents /cro/respond]
  AG -->|structured JSON| R
  R -->|checks after: schema, links/prices/dates/promises, human claims, length; score in code| R
  R -->|autopilot| SQ[send queue]
  R -->|review| DR[draft on the conversation]
  R -->|escalate| N[notifications]
  R -->|handover| H[handover: crm_lead, round-robin, email + bell]
  H --> X[CRM connector: mock now; HubSpot / Zoho / Salesforce later]
  UI[Console: CRO agent, inbox, qualified leads] --> API --> DB
```

- The agents service only talks to the model; the API owns every decision that matters (score, handover, sending, suppression). See [cro-agent.md](cro-agent.md).
- Each turn writes a `qualifications` row with the signals, the code score, the model's own score, tokens and cost.
- AI drafts, handover summaries, CRM notes and connector settings are encrypted at rest like other PII.

## Automation and analytics (Phase 5)

```mermaid
flowchart LR
  W[API writes: Prisma extension for leads, tracking, replies, handover] -->|ids only| O[(automation_events outbox)]
  O --> F[engine feeders: outbox every 5 s, no-reply sweep every 15 min, cron tick every minute]
  F -->|conditions hold; unique rule + key| R[(automation_runs)]
  R --> Q[(BullMQ automation)]
  Q --> X[api-worker: execute actions]
  X -->|send_template| SQ[send queue: suppression, consent, window, caps, DRY_RUN]
  X --> AU[audit_logs]
  X -->|5 failures| DL[dead letter + notification]
  DB[(Postgres)] --> AN[analytics: live totals; metrics_daily for closed days]
  AN --> UI[Console: Automation, Analytics, dashboard tiles]
```

- Rules are `conditions → actions` with event or time triggers; runs are deduplicated per rule and key, retried with exponential backoff, and kept as dead letters after 5 failures. See [automation.md](automation.md).
- Automated messages reuse the Phase 3 send path and add their own limits: 1 per contact per 24 h, 3 unanswered follow-ups, send hours, shared caps, WhatsApp opt-in only.
- Analytics counts live in the business time zone (app setting, default Asia/Karachi). See [analytics.md](analytics.md).

## Production on AWS (Phase 6)

The full diagram and sizes are in [deployment.md](deployment.md#what-it-builds). In short:
CloudFront and AWS WAF → a VPC origin → an internal load balancer → ECS Fargate tasks (web, api,
api-worker, extractor, extractor-worker, agents) in private subnets, with RDS PostgreSQL 17 and
ElastiCache Redis. Each task has an OpenTelemetry collector beside it that sends metrics to
Amazon Managed Prometheus and traces to X-Ray.

Running several copies of each service is safe:

- Rate limits, the dispatcher, the scheduler and the campaign builder use Redis (locks and
  shared counters), so only one copy does each periodic job at a time.
- Runs, sends and events are claimed with conditional updates or unique keys, so two copies
  can't act on the same one (the load test ran two schedulers at once without a duplicate).
- The audit log is partitioned by month; whole expired months are dropped.

## Request path (Phase 1)

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as web (Next.js)
  participant A as api (NestJS)
  participant R as Redis
  participant P as Postgres
  B->>W: POST /api/v1/users (cookies + X-CSRF-Token)
  W->>A: proxied (same-origin for the browser)
  A->>A: RequestContext (requestId, ip)
  A->>A: ThrottlerGuard
  A->>A: AuthGuard: verify JWT, CSRF double-submit
  A->>R: session revoked? (deny-list)
  A->>A: PermissionsGuard
  A->>R: role permissions (cached)
  A->>P: write via extended Prisma client (encrypts PII)
  A->>P: audit_logs row (before/after, redacted)
  A-->>B: JSON (decrypted)
```

## Repository layout

| Path | What |
|---|---|
| `apps/web` | Next.js admin console. Talks only to its own origin; `/api/v1/*` is proxied to the API so auth cookies stay first-party. |
| `apps/api` | NestJS API. Prisma schema and seed in `prisma/`. |
| `services/extractor` | Python extraction: FastAPI trigger endpoint, Celery worker, Places discovery and directory connectors, Scrapy crawler, extraction and keyword categorisation, fixture sites for offline runs. |
| `services/agents` | Python agents service: `/classify` (Appendix B prompt, Anthropic or mock). The CRO agent arrives in P4. |
| `packages/shared` | Permission catalogue, role definitions, zod schemas and DTO types shared by web and api. |
| `infra` | docker compose, Dockerfiles, migrate script. Terraform/CDK in P6. |
| `docs` | This folder. |

## Key decisions

| Decision | Why |
|---|---|
| Single-tenant (one install per company) | Agreed before P1. Per-install config chooses the LLM and providers. Multi-tenancy would add `tenant_id` + row-level security everywhere. |
| Whole data model in the first migration | Later phases add columns rather than reshape tables. |
| App-layer AES-256-GCM for PII + HMAC blind indexes | Encrypted at rest independently of disk encryption; equality lookups (login by email, dedupe, suppression) still work. |
| Same-origin proxy instead of CORS for the console | HttpOnly `SameSite=Strict` cookies, no third-party cookie issues, simple CSP. |
| Audit at the data layer (Prisma extension) | Every write is captured without each service remembering to log it. |
| Own TOTP implementation (RFC 6238) | Gives the matched time step for replay protection; tested against the RFC vectors. |
| Places for discovery only, websites for data (P2) | Google's terms allow storing only the place ID. What a company publishes on its own website is a clearer lawful basis for B2B outreach. |
| Extractor writes through the API, not the database | One place for dedupe, encryption, audit and validation. The extractor holds no database credentials. |
| One subprocess per job | Twisted's reactor can't restart in a process; a subprocess also isolates crashes and memory. |
| Terraform, one AWS account, eu-west-1 (P6) | Plain, reviewable infrastructure; Ireland is close to the target markets and has every service needed. Staging and production are separate stacks. |
| Internal load balancer behind a CloudFront VPC origin (P6) | Nothing in the VPC is public; WAF and TLS sit at the edge. |
| Webhooks stored in the request, applied by the worker (P6) | Keeps webhook responses fast under bursts; nothing is lost because the event is stored first. |
| Large launches built by the worker (P6) | A 145k-recipient list takes about 100 s to build; requests must finish within 60 s. |
