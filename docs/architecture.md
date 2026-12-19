# LeadPilot architecture

Status: Phase 1 (Foundation). Boxes marked *P2+* exist as stubs or placeholders.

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
    EXT[extractor<br/>FastAPI · P2]
    AG[agents<br/>FastAPI · CRO agent · P4]
    WK[workers<br/>BullMQ / Celery · P3+]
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
  API --> AG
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
| `services/extractor` | Python extraction service (health + connector interface in P1). |
| `services/agents` | Python agents service (health + LLM provider interface in P1). |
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
