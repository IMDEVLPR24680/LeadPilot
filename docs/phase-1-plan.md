# LeadPilot: Phase 1 (Foundation) plan

Status: **approved with defaults (single-tenant, pnpm + Turborepo); built and verified locally on 2026-12-19.** Typecheck, lint, unit tests (45), API e2e (27), Playwright e2e (6), Python checks and the full Docker stack pass. CI has not run yet (no GitHub remote). See "Changes from this plan" at the end.

Phase 1 is done when login with 2FA works, role-gated pages work, audit rows are written and CI is green.

---

## 0. Environment check (blocker)

This machine currently has **none** of the runtime toolchain on PATH:

| Tool | Needed for | Found |
|---|---|---|
| Node.js 22 LTS + pnpm 9 | web, api, shared | missing |
| Python 3.12 + uv | extractor, agents | missing (only the Windows Store stub) |
| Docker Desktop | docker-compose stack, Postgres, Redis | missing |
| Git | repo, CI | missing (folder is not a git repo) |

I can write all the code without them, but I can't run, test or verify anything until they're installed. Install commands (winget):

```powershell
winget install OpenJS.NodeJS.LTS Python.Python.3.12 Docker.DockerDesktop Git.Git astral-sh.uv
```

Then `corepack enable` to get pnpm.

---

## 1. Folder tree (Phase 1 scope)

Monorepo with **pnpm workspaces + Turborepo** for the TS side and **uv** for the Python services.

```
LeadPilot/
├─ apps/
│  ├─ api/                          NestJS 11
│  │  ├─ prisma/
│  │  │  ├─ schema.prisma
│  │  │  ├─ migrations/
│  │  │  └─ seed.ts                 roles, permissions, Super Admin, demo users, 4 industries
│  │  ├─ src/
│  │  │  ├─ main.ts                 helmet, CORS allow-list, Swagger at /docs, global zod pipe
│  │  │  ├─ app.module.ts
│  │  │  ├─ config/                 env schema (zod), typed ConfigService
│  │  │  ├─ common/
│  │  │  │  ├─ crypto/              AES-256-GCM field encryption + HMAC blind index
│  │  │  │  ├─ context/             AsyncLocalStorage request context (actor, ip, requestId)
│  │  │  │  ├─ logging/             pino JSON logs + OpenTelemetry hooks
│  │  │  │  ├─ filters/             problem+json error filter
│  │  │  │  └─ throttling/          @nestjs/throttler on Redis
│  │  │  ├─ prisma/                 PrismaService + audit and encryption client extensions
│  │  │  ├─ auth/                   login, refresh, logout, 2FA (TOTP), password policy
│  │  │  ├─ rbac/                   @RequirePermissions decorator, PermissionsGuard
│  │  │  ├─ users/  roles/  groups/  sessions/
│  │  │  ├─ audit/                  audit log query endpoints
│  │  │  └─ health/                 /health/live, /health/ready (db + redis)
│  │  └─ test/                      unit + e2e (supertest, Testcontainers Postgres)
│  └─ web/                          Next.js 15 App Router, React 19, Tailwind 4, shadcn/ui
│     ├─ src/app/
│     │  ├─ (auth)/login/  (auth)/2fa/
│     │  └─ (console)/              sidebar shell, role-gated nav
│     │     ├─ dashboard/  users/  roles/  groups/  security/{sessions,audit,2fa}/
│     │     └─ leads/ campaigns/ conversations/ ... (placeholder pages, permission-gated)
│     ├─ src/middleware.ts          redirect unauthenticated users to /login
│     ├─ src/lib/api.ts             typed fetch client, silent refresh
│     ├─ src/lib/rbac.ts            <Can permission="..."> + useCan()
│     └─ e2e/                       Playwright: login → 2FA → role-gated pages
├─ services/
│  ├─ extractor/                    FastAPI skeleton: /health, settings, ruff, mypy, pytest
│  └─ agents/                       FastAPI skeleton + LLM provider interface stub
├─ packages/
│  ├─ shared/                       zod schemas, permission constants, role names, DTO types
│  ├─ eslint-config/  tsconfig/
├─ infra/
│  ├─ docker-compose.yml
│  ├─ docker/                       Dockerfiles (api, web, python base)
│  └─ terraform/                    README stub only in P1
├─ .github/workflows/ci.yml
├─ docs/
│  ├─ architecture.md               Mermaid diagram
│  ├─ security.md                   auth, RBAC, encryption, audit
│  ├─ runbook.md                    local setup, common tasks
│  ├─ phase-1-demo.md               demo script
│  └─ phase-1-plan.md               this file
├─ .env.example
├─ CLAUDE.md                        copy of the master prompt
├─ package.json  pnpm-workspace.yaml  turbo.json
└─ README.md
```

---

## 2. Prisma schema draft

The full data model from the brief goes into the first migration so later phases only add columns, not reshape tables. Only the auth/RBAC/audit tables get business logic in P1.

PII handling: columns marked `/// @encrypted` are stored as AES-256-GCM ciphertext (`v1:iv:tag:data`, base64) by a Prisma client extension. When a value must be looked up or de-duplicated, a sibling `*_hash` column holds an HMAC-SHA256 blind index with a separate key.

```prisma
generator client {
  provider        = "prisma-client-js"
  previewFeatures = ["fullTextSearchPostgres"]
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

// ───────────────────────── Identity & access ─────────────────────────

model User {
  id                 String    @id @default(uuid()) @db.Uuid
  email              String    /// @encrypted
  emailHash          String    @unique @map("email_hash")
  name               String
  passwordHash       String    @map("password_hash")       // argon2id
  roleId             String    @map("role_id") @db.Uuid
  status             UserStatus @default(active)
  twofaEnabled       Boolean   @default(false) @map("twofa_enabled")
  failedLoginCount   Int       @default(0) @map("failed_login_count")
  lockedUntil        DateTime? @map("locked_until")
  passwordChangedAt  DateTime  @default(now()) @map("password_changed_at")
  lastLoginAt        DateTime? @map("last_login_at")
  createdAt          DateTime  @default(now()) @map("created_at")
  updatedAt          DateTime  @updatedAt @map("updated_at")
  deletedAt          DateTime? @map("deleted_at")

  role        Role          @relation(fields: [roleId], references: [id])
  groups      UserGroup[]
  sessions    Session[]
  twofa       TwofaSecret?
  passwordHistory PasswordHistory[]
  ownedCampaigns  Campaign[]    @relation("CampaignOwner")
  assignedLeads   CrmLead[]     @relation("LeadAssignee")
  conversations   Conversation[] @relation("ConversationUser")

  @@map("users")
}

enum UserStatus { active disabled invited }

model Role {
  id          String  @id @default(uuid()) @db.Uuid
  name        String  @unique                 // "Super Admin", "Admin", ...
  slug        String  @unique                 // super_admin, admin, campaign_manager, sales_staff, viewer
  description String?
  isSystem    Boolean @default(false) @map("is_system")   // system roles can't be deleted
  dataScope   DataScope @default(all) @map("data_scope")  // sales_staff = assigned_only
  createdAt   DateTime @default(now()) @map("created_at")
  updatedAt   DateTime @updatedAt @map("updated_at")

  users       User[]
  permissions RolePermission[]

  @@map("roles")
}

enum DataScope { all group assigned_only }

model Permission {
  id          String @id @default(uuid()) @db.Uuid
  key         String @unique                  // "<resource>:<action>", e.g. "leads:update"
  resource    String
  action      String
  description String?

  roles RolePermission[]

  @@map("permissions")
}

model RolePermission {
  roleId       String @map("role_id") @db.Uuid
  permissionId String @map("permission_id") @db.Uuid
  role       Role       @relation(fields: [roleId], references: [id], onDelete: Cascade)
  permission Permission @relation(fields: [permissionId], references: [id], onDelete: Cascade)

  @@id([roleId, permissionId])
  @@map("role_permissions")
}

model Group {
  id          String  @id @default(uuid()) @db.Uuid
  name        String  @unique
  description String?
  industryId  String? @map("industry_id") @db.Uuid    // staff group per industry (round-robin in P4)
  rrCursor    Int     @default(0) @map("rr_cursor")
  createdAt   DateTime @default(now()) @map("created_at")
  updatedAt   DateTime @updatedAt @map("updated_at")

  industry Industry?  @relation(fields: [industryId], references: [id])
  members  UserGroup[]

  @@map("groups")
}

model UserGroup {
  userId  String @map("user_id") @db.Uuid
  groupId String @map("group_id") @db.Uuid
  addedAt DateTime @default(now()) @map("added_at")
  user  User  @relation(fields: [userId], references: [id], onDelete: Cascade)
  group Group @relation(fields: [groupId], references: [id], onDelete: Cascade)

  @@id([userId, groupId])
  @@map("user_groups")
}

model Session {
  id               String    @id @default(uuid()) @db.Uuid
  userId           String    @map("user_id") @db.Uuid
  familyId         String    @map("family_id") @db.Uuid   // refresh-token rotation family
  refreshTokenHash String    @unique @map("refresh_token_hash")
  ip               String?
  userAgent        String?   @map("user_agent")
  createdAt        DateTime  @default(now()) @map("created_at")
  lastUsedAt       DateTime  @default(now()) @map("last_used_at")
  expiresAt        DateTime  @map("expires_at")
  revokedAt        DateTime? @map("revoked_at")
  revokedReason    String?   @map("revoked_reason")         // logout | reuse_detected | admin | password_change

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@index([familyId])
  @@map("sessions")
}

model TwofaSecret {
  userId         String   @id @map("user_id") @db.Uuid
  secret         String   /// @encrypted  (base32 TOTP secret)
  recoveryCodes  String[] @map("recovery_codes")   // argon2 hashes, single use
  confirmedAt    DateTime? @map("confirmed_at")
  lastUsedStep   BigInt?  @map("last_used_step")   // blocks TOTP replay
  createdAt      DateTime @default(now()) @map("created_at")

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@map("twofa_secrets")
}

model PasswordHistory {
  id           String   @id @default(uuid()) @db.Uuid
  userId       String   @map("user_id") @db.Uuid
  passwordHash String   @map("password_hash")
  createdAt    DateTime @default(now()) @map("created_at")
  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@map("password_history")
}

model SecuritySetting {
  key       String   @id                     // password_min_length, require_2fa_roles, session_ttl_hours, ...
  value     Json
  updatedAt DateTime @updatedAt @map("updated_at")
  @@map("security_settings")
}

// ───────────────────────── Leads ─────────────────────────

model Industry {
  id       String   @id @default(uuid()) @db.Uuid
  name     String   @unique
  slug     String   @unique
  keywords String[]
  active   Boolean  @default(true)

  companies Company[]
  templates Template[]
  groups    Group[]

  @@map("industries")
}

model Source {
  id         String       @id @default(uuid()) @db.Uuid
  name       String
  type       SourceType
  baseUrl    String?      @map("base_url")
  robotsOk   Boolean?     @map("robots_ok")
  status     SourceStatus @default(active)
  rateLimit  Json?        @map("rate_limit")       // { rps, burst, perDomain }
  lastRunAt  DateTime?    @map("last_run_at")

  jobs      ExtractionJob[]
  companies Company[]

  @@map("sources")
}

enum SourceType   { provider_api crawler }
enum SourceStatus { active paused blocked }

model ExtractionJob {
  id         String    @id @default(uuid()) @db.Uuid
  sourceId   String    @map("source_id") @db.Uuid
  query      Json
  status     JobStatus @default(queued)
  cursor     Json?                                  // resumability
  statsJson  Json?     @map("stats_json")
  startedAt  DateTime? @map("started_at")
  finishedAt DateTime? @map("finished_at")
  error      String?

  source Source @relation(fields: [sourceId], references: [id])

  @@index([sourceId, status])
  @@map("extraction_jobs")
}

enum JobStatus { queued running succeeded failed cancelled }

model Company {
  id                 String   @id @default(uuid()) @db.Uuid
  name               String
  normalizedName     String   @map("normalized_name")
  website            String?
  domain             String?
  phoneE164          String?  @map("phone_e164")     /// @encrypted
  phoneHash          String?  @map("phone_hash")
  email              String?                          /// @encrypted
  emailHash          String?  @map("email_hash")
  city               String?
  country            String?  @db.Char(2)
  industryId         String?  @map("industry_id") @db.Uuid
  industryConfidence Float?   @map("industry_confidence")
  sourceId           String?  @map("source_id") @db.Uuid
  sourceUrl          String?  @map("source_url")
  sourceType         SourceType? @map("source_type")
  collectedAt        DateTime @default(now()) @map("collected_at")
  lawfulBasis        LawfulBasis @map("lawful_basis")
  dedupeHash         String   @unique @map("dedupe_hash")
  status             CompanyStatus @default(new)
  retentionUntil     DateTime? @map("retention_until")
  createdAt          DateTime @default(now()) @map("created_at")
  updatedAt          DateTime @updatedAt @map("updated_at")

  industry Industry? @relation(fields: [industryId], references: [id])
  source   Source?   @relation(fields: [sourceId], references: [id])
  contacts Contact[]
  crmLeads CrmLead[]

  @@index([industryId, status])
  @@index([domain])
  @@index([city, country])
  @@map("companies")
}

enum LawfulBasis   { legitimate_interest consent contract }
enum CompanyStatus { new review active contacted qualified customer do_not_contact }

model Contact {
  id           String  @id @default(uuid()) @db.Uuid
  companyId    String  @map("company_id") @db.Uuid
  name         String?                         /// @encrypted
  role         String?
  email        String?                         /// @encrypted
  emailHash    String? @map("email_hash")
  phoneE164    String? @map("phone_e164")      /// @encrypted
  phoneHash    String? @map("phone_hash")
  optInStatus  OptInStatus @default(unknown) @map("opt_in_status")
  createdAt    DateTime @default(now()) @map("created_at")
  updatedAt    DateTime @updatedAt @map("updated_at")

  company       Company @relation(fields: [companyId], references: [id], onDelete: Cascade)
  recipients    CampaignRecipient[]
  conversations Conversation[]
  crmLeads      CrmLead[]

  @@index([companyId])
  @@index([emailHash])
  @@index([phoneHash])
  @@map("contacts")
}

enum OptInStatus { unknown opted_in opted_out }

model SuppressionEntry {
  id        String   @id @default(uuid()) @db.Uuid
  channel   Channel                            // email | whatsapp | all
  valueHash String   @map("value_hash")        // HMAC of normalised email / E.164
  reason    String                             // unsubscribe | bounce | complaint | stop_keyword | dsr_delete | manual
  createdAt DateTime @default(now()) @map("created_at")

  @@unique([channel, valueHash])
  @@map("suppression_list")
}

enum Channel { email whatsapp all }

// ───────────────────────── Outreach ─────────────────────────

model Template {
  id             String   @id @default(uuid()) @db.Uuid
  channel        Channel
  industryId     String?  @map("industry_id") @db.Uuid
  name           String
  subject        String?
  body           String
  variables      String[]
  personalise    Boolean  @default(false)
  waTemplateName String?  @map("wa_template_name")
  waLanguage     String?  @map("wa_language")
  waStatus       WaTemplateStatus? @map("wa_status")
  createdAt      DateTime @default(now()) @map("created_at")
  updatedAt      DateTime @updatedAt @map("updated_at")

  industry  Industry?  @relation(fields: [industryId], references: [id])
  campaigns Campaign[]

  @@map("templates")
}

enum WaTemplateStatus { pending approved rejected paused disabled }

model Campaign {
  id             String         @id @default(uuid()) @db.Uuid
  name           String
  channel        Channel
  industryFilter Json?          @map("industry_filter")
  templateId     String         @map("template_id") @db.Uuid
  schedule       Json?
  throttle       Json?
  status         CampaignStatus @default(draft)
  pausedReason   String?        @map("paused_reason")
  ownerId        String         @map("owner_id") @db.Uuid
  createdAt      DateTime @default(now()) @map("created_at")
  updatedAt      DateTime @updatedAt @map("updated_at")

  template   Template @relation(fields: [templateId], references: [id])
  owner      User     @relation("CampaignOwner", fields: [ownerId], references: [id])
  recipients CampaignRecipient[]

  @@map("campaigns")
}

enum CampaignStatus { draft scheduled running paused completed cancelled }

model CampaignRecipient {
  campaignId   String    @map("campaign_id") @db.Uuid
  contactId    String    @map("contact_id") @db.Uuid
  status       RecipientStatus @default(pending)
  providerMsgId String?  @map("provider_msg_id")
  sentAt       DateTime? @map("sent_at")
  deliveredAt  DateTime? @map("delivered_at")
  openedAt     DateTime? @map("opened_at")
  clickedAt    DateTime? @map("clicked_at")
  repliedAt    DateTime? @map("replied_at")
  bounced      Boolean   @default(false)
  complained   Boolean   @default(false)
  unsubscribed Boolean   @default(false)

  campaign Campaign @relation(fields: [campaignId], references: [id], onDelete: Cascade)
  contact  Contact  @relation(fields: [contactId], references: [id])

  @@id([campaignId, contactId])
  @@index([providerMsgId])
  @@map("campaign_recipients")
}

enum RecipientStatus { pending queued sent delivered failed skipped_suppressed }

// ───────────────────────── Conversations & CRO ─────────────────────────

model Conversation {
  id                 String   @id @default(uuid()) @db.Uuid
  contactId          String   @map("contact_id") @db.Uuid
  channel            Channel
  status             ConversationStatus @default(open)
  waWindowExpiresAt  DateTime? @map("wa_window_expires_at")
  assignedAgent      AgentKind @default(cro) @map("assigned_agent")
  assignedUserId     String?  @map("assigned_user_id") @db.Uuid
  unansweredFollowups Int     @default(0) @map("unanswered_followups")
  createdAt          DateTime @default(now()) @map("created_at")
  updatedAt          DateTime @updatedAt @map("updated_at")

  contact        Contact @relation(fields: [contactId], references: [id])
  assignedUser   User?   @relation("ConversationUser", fields: [assignedUserId], references: [id])
  messages       Message[]
  qualifications Qualification[]

  @@index([contactId, channel])
  @@map("conversations")
}

enum ConversationStatus { open escalated handed_over closed opted_out }
enum AgentKind { cro user }

model Message {
  id             String   @id @default(uuid()) @db.Uuid
  conversationId String   @map("conversation_id") @db.Uuid
  direction      Direction
  body           String                         /// @encrypted
  providerMsgId  String?  @unique @map("provider_msg_id")
  status         String?
  aiGenerated    Boolean  @default(false) @map("ai_generated")
  createdAt      DateTime @default(now()) @map("created_at")

  conversation Conversation @relation(fields: [conversationId], references: [id], onDelete: Cascade)

  @@index([conversationId, createdAt])
  @@map("messages")
}

enum Direction { inbound outbound }

model Qualification {
  id             String   @id @default(uuid()) @db.Uuid
  conversationId String   @map("conversation_id") @db.Uuid
  score          Int
  interestLevel  String   @map("interest_level")
  industryFit    String   @map("industry_fit")
  intent         String
  budgetSignal   String   @map("budget_signal")
  timelineSignal String   @map("timeline_signal")
  decisionMaker  String   @map("decision_maker")
  rationale      String
  qualifiedAt    DateTime @default(now()) @map("qualified_at")

  conversation Conversation @relation(fields: [conversationId], references: [id], onDelete: Cascade)
  crmLeads     CrmLead[]

  @@map("qualifications")
}

model CrmLead {
  id              String  @id @default(uuid()) @db.Uuid
  companyId       String  @map("company_id") @db.Uuid
  contactId       String  @map("contact_id") @db.Uuid
  qualificationId String? @map("qualification_id") @db.Uuid
  assignedToId    String? @map("assigned_to") @db.Uuid
  stage           String  @default("new")
  externalCrmId   String? @map("external_crm_id")
  notes           String?
  createdAt       DateTime @default(now()) @map("created_at")
  updatedAt       DateTime @updatedAt @map("updated_at")

  company       Company        @relation(fields: [companyId], references: [id])
  contact       Contact        @relation(fields: [contactId], references: [id])
  qualification Qualification? @relation(fields: [qualificationId], references: [id])
  assignedTo    User?          @relation("LeadAssignee", fields: [assignedToId], references: [id])

  @@index([assignedToId, stage])
  @@map("crm_leads")
}

// ───────────────────────── Automation & audit ─────────────────────────

model AutomationRule {
  id            String   @id @default(uuid()) @db.Uuid
  name          String
  triggerType   TriggerType @map("trigger_type")
  triggerConfig Json     @map("trigger_config")
  conditionsJson Json    @map("conditions_json")
  actionsJson   Json     @map("actions_json")
  active        Boolean  @default(true)
  createdAt     DateTime @default(now()) @map("created_at")
  updatedAt     DateTime @updatedAt @map("updated_at")

  @@map("automation_rules")
}

enum TriggerType { event time }

model AuditLog {
  id         BigInt   @id @default(autoincrement())
  actorType  ActorType @map("actor_type")     // user | system | agent | webhook
  actorId    String?  @map("actor_id")
  action     String                            // create | update | delete | login | login_failed | 2fa_enabled | ...
  entity     String
  entityId   String?  @map("entity_id")
  beforeJson Json?    @map("before_json")      // PII fields redacted
  afterJson  Json?    @map("after_json")
  ip         String?
  requestId  String?  @map("request_id")
  createdAt  DateTime @default(now()) @map("created_at")

  @@index([entity, entityId])
  @@index([actorId, createdAt])
  @@index([createdAt])
  @@map("audit_logs")
}

enum ActorType { user system agent webhook }
```

`audit_logs` is append-only: the app DB role gets `INSERT, SELECT` only on it (enforced in a raw SQL migration). Monthly partitioning comes in P6.

---

## 3. Auth & RBAC endpoints (NestJS, prefix `/api/v1`)

### Auth

| Method | Path | Notes |
|---|---|---|
| POST | `/auth/login` | email + password. If 2FA is on (or required for the role), returns `{ mfaRequired, challengeToken }` (5-min JWT) and no session yet. Lockout after 5 failures for 15 min. |
| POST | `/auth/2fa/verify` | challengeToken + TOTP or recovery code → session |
| POST | `/auth/refresh` | rotates refresh token; reuse of an old token revokes the whole family |
| POST | `/auth/logout` | revokes current session |
| POST | `/auth/logout-all` | revokes all sessions of the user |
| GET | `/auth/me` | profile, role, flat permission list, data scope |
| POST | `/auth/2fa/setup` | returns otpauth URI + QR (data URL); secret stored unconfirmed |
| POST | `/auth/2fa/enable` | confirm with a TOTP code → returns 10 recovery codes (shown once) |
| POST | `/auth/2fa/disable` | needs password + TOTP; refused if the role requires 2FA |
| POST | `/auth/2fa/recovery-codes` | regenerate (needs TOTP) |
| POST | `/auth/password/change` | policy + history check, revokes other sessions |
| POST | `/auth/2fa/forced-setup` | for users whose role requires 2FA but haven't set it up yet (challenge-token scoped) |

Tokens: access JWT 15 min, refresh opaque 256-bit, 7 days (sliding, max 30). Both are set as `HttpOnly; Secure; SameSite=Strict` cookies for the web console; `Authorization: Bearer` is also accepted for Swagger/API clients. State-changing cookie requests must carry an `X-CSRF-Token` matching a double-submit cookie.

Password reset by email is deferred to P3 (no email provider in P1). In P1 an admin can force-reset a user's password.

### Users, roles, groups (guarded by `PermissionsGuard`)

| Method | Path | Permission |
|---|---|---|
| GET | `/users` (filter, paginate) | `users:read` |
| POST | `/users` | `users:create` |
| GET | `/users/:id` | `users:read` |
| PATCH | `/users/:id` | `users:update` |
| POST | `/users/:id/disable` / `/enable` | `users:update` |
| POST | `/users/:id/reset-password` | `users:update` |
| POST | `/users/:id/reset-2fa` | `security:manage` |
| DELETE | `/users/:id` (soft) | `users:delete` |
| GET | `/roles` | `roles:read` |
| POST | `/roles` | `roles:manage` |
| PATCH | `/roles/:id` | `roles:manage` |
| DELETE | `/roles/:id` (non-system only) | `roles:manage` |
| GET | `/permissions` | `roles:read` |
| GET | `/roles/matrix` | `roles:read` (role × permission grid) |
| PUT | `/roles/:id/permissions` | `roles:manage` |
| GET/POST/PATCH/DELETE | `/groups`, `/groups/:id` | `groups:read` / `groups:manage` |
| PUT | `/groups/:id/members` | `groups:manage` |

### Security

| Method | Path | Permission |
|---|---|---|
| GET | `/sessions` (own) | authenticated |
| GET | `/sessions/all` | `security:read` |
| DELETE | `/sessions/:id` | own, or `security:manage` |
| GET | `/audit-logs` (filter by actor, entity, action, date) | `audit:read` |
| GET/PUT | `/security/settings` | `security:read` / `security:manage` |
| GET | `/health/live`, `/health/ready` | public |

Rules: Super Admin can't be demoted or deleted by anyone but another Super Admin; you can't remove your own `roles:manage`. Every change to roles, permissions or groups busts a Redis permission cache.

### Permission catalogue (seeded, extended per phase)

`users:{read,create,update,delete}` · `roles:{read,manage}` · `groups:{read,manage}` · `security:{read,manage}` · `audit:read` · `leads:{read,create,update,delete,import,export}` · `sources:{read,manage}` · `templates:{read,manage}` · `campaigns:{read,manage,launch}` · `conversations:{read,reply,takeover}` · `crm:{read,assign}` · `automation:{read,manage}` · `analytics:read`

| Role | Default grant | Data scope |
|---|---|---|
| Super Admin | everything | all |
| Admin | everything except `roles:manage` on system roles and `security:manage` | all |
| Campaign Manager | leads (no delete), sources:read, templates, campaigns, conversations, analytics | all |
| Sales Staff | leads:read, conversations:{read,reply,takeover}, crm:read | assigned_only |
| Viewer | all `:read` except audit and security | all |

2FA required by default for Super Admin and Admin (editable in security settings).

### Audit

Two layers:
1. **Prisma client extension** wraps `create/update/upsert/delete/*Many` on every model except `AuditLog`. It reads the row before the write, runs it, and inserts an `audit_logs` row in the same transaction with actor, IP and requestId from AsyncLocalStorage. Encrypted and hash fields are redacted as `"[redacted]"`.
2. **Explicit auth events** (login, login_failed, lockout, 2fa_enabled/disabled, token_reuse_detected, logout) are written by the auth service, since they aren't plain row writes.

---

## 4. docker-compose services (`infra/docker-compose.yml`)

| Service | Image / build | Port | Notes |
|---|---|---|---|
| `postgres` | `postgres:17-alpine` | 5432 | volume `pgdata`, healthcheck `pg_isready` |
| `redis` | `redis:7-alpine` | 6379 | AOF on, healthcheck |
| `migrate` | build `apps/api` | – | one-shot: `prisma migrate deploy && prisma db seed`, then exits |
| `api` | build `apps/api` | 4000 | depends on migrate (completed), postgres, redis (healthy); Swagger at `/docs` |
| `web` | build `apps/web` | 3000 | `NEXT_PUBLIC_API_URL=http://localhost:4000` |
| `extractor` | build `services/extractor` | 8001 | FastAPI `/health` only in P1 |
| `agents` | build `services/agents` | 8002 | FastAPI `/health` only in P1 |
| `mailpit` | `axllent/mailpit` | 8025 / 1025 | dev mail catcher, ready for P3 and staff notifications |

Profiles: `default` runs everything; `deps` runs only postgres + redis + mailpit, for running api/web on the host with hot reload. `DRY_RUN=true` is the default in `.env.example`.

---

## 5. CI (`.github/workflows/ci.yml`)

Jobs on every push / PR:
1. **ts**: pnpm install (cached) → lint → typecheck (strict) → unit tests → `prisma validate` + `prisma migrate diff` check
2. **api-e2e**: Postgres + Redis service containers → migrate + seed → supertest e2e (login, 2FA, refresh-reuse, RBAC 403s, audit rows)
3. **python**: matrix over `extractor`, `agents` → uv sync → ruff → mypy --strict → pytest
4. **web-e2e**: compose stack up → Playwright: login → 2FA → Sales Staff can't see Users page, Admin can
5. **security**: `pnpm audit --prod`, `pip-audit`, gitleaks, Trivy scan of built images
6. **docker**: build all images (no push in P1)

---

## 6. Phase 1 acceptance checks

| Check | How it's verified |
|---|---|
| Login with 2FA works | Playwright: seeded admin logs in, sets up TOTP (code generated in-test with `otplib`), logs out, logs back in with TOTP |
| Role-gated pages work | API e2e: each role hits each endpoint and gets 200/403 as the matrix says. UI e2e: nav items and pages hidden/blocked per role |
| Audit rows are written | e2e: creating a user, changing a role and logging in each produce the expected `audit_logs` rows with redacted PII |
| CI is green | workflow passes on GitHub (needs a repo and a push, see open decisions) |

Phase 1 ends with updated `/docs`, `docs/phase-1-demo.md` and a summary.

---

## 7. Decisions I need from you before "go"

1. **Toolchain**: are you OK installing Node 22, Python 3.12, Docker Desktop, Git and uv (section 0)? Without them I can write code but can't run or verify it.
2. **Multi-tenancy**: the brief says the LLM provider is "selectable per tenant". Is LeadPilot single-company (one install per client) or multi-tenant SaaS (one install, many client companies)? Multi-tenant adds a `tenants` table and `tenant_id` + row-level security on every table, which is far cheaper to add now than later. My default: **single-tenant**, with per-install config.
3. **Git hosting**: should I `git init` here, and do you have a GitHub repo to push to for CI?
4. **Package manager**: pnpm + Turborepo (my default) OK?

The six business questions in the brief (countries, data sources, volumes, CRM, LLM budget, AWS account) are due before P2, so I'll raise them at the end of P1.

---

## Changes from this plan (made during the build)

| Planned | Built | Why |
|---|---|---|
| Browser calls the API cross-origin with CORS | The web server proxies `/api/v1/*` to the API (Next.js rewrite) | Auth cookies stay first-party with `SameSite=Strict`; simpler CSP. CORS allow-list still guards direct callers. |
| `packages/eslint-config`, `packages/tsconfig` | Root `eslint.config.mjs` and `tsconfig.base.json` | Less ceremony for three TS packages. |
| Audit row written in the same transaction | Written right after the write, outside the caller's transaction | Prisma extensions can't join the caller's interactive transaction. A rolled-back write leaves an audit row of the attempt. |
| `twofa_secrets.last_used_step` BigInt | Int | TOTP steps fit in 32 bits until the year 4000+, and Int avoids BigInt JSON issues. |
| – | Added `users.must_change_password`, `sessions.absolute_expires_at`, `extraction_jobs.created_at`, `sources.created_at/updated_at` | Temporary passwords, 30-day absolute refresh limit, ordering. |
| `POST /auth/2fa/forced-setup` | Plus `POST /auth/2fa/forced-enable` | Enrolment during sign-in needs a confirm step that also starts the session. |
| – | `GET /industries` | Industry picker for staff groups. |
| Account pages under `/security/*` | `/account` (2FA, password) and `/account/sessions`; admin pages stay under `/security/*` | Separates "my account" from platform administration. |
| OpenTelemetry hooks | Structured pino JSON logs with request ids now; OpenTelemetry + Sentry in P6 | Nothing to trace across services until P2/P3. |
| Redis-backed rate limiting | In-memory throttler (single API instance) | Moves to Redis storage before scaling out (P6). |
| Initial Prisma migration committed | `prisma/migrations/…_init` generated | The migrate script still falls back to `prisma db push` if no migration exists. |
| Fixed 5/min limit on credential endpoints | `AUTH_RATE_LIMIT_PER_MINUTE` (default 5); a 429 returns "Too many attempts" in plain words | The browser suite signs in more than 5 times a minute; CI raises the limit for that job only. |
| Next.js standalone output always on | Only in the Docker build (`NEXT_OUTPUT=standalone`) | Standalone output needs symlinks, which Windows blocks without Developer Mode. |
