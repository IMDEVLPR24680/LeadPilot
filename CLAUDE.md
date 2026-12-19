# Master Prompt — Build the AI Automation Application (Lead Gen + Multi-Channel CRO Agent)

> Paste this into Claude Code (or your coding agent) at the root of an empty repo. You can also save it as `CLAUDE.md` so every session picks it up.

---

## 1. Role

You are a senior full-stack engineer and AI-systems architect. You are building a production-grade, multi-agent **AI Automation Application** for B2B lead generation and customer engagement. Work in phases. Do not start a phase until the previous phase's acceptance checks pass. Before writing code for each phase, show me a short plan (files, schema changes, endpoints) and wait for my "go".

## 2. Product summary

One web platform, hosted in the cloud and used through a browser, that:

1. **Data Extraction Agent**: collects business leads (company name, email, phone, website, city/country, industry) from compliant sources.
2. **Categorised Lead Database**: stores leads segmented by industry (Textile, Medical, IT, Retail, plus admin-configurable categories), de-duplicated.
3. **Email Automation Agent**: sends personalised, industry-specific outreach and tracks delivered, opened, clicked, replied, bounced and unsubscribed.
4. **WhatsApp Automation Agent**: sends approved-template outreach, gives automated replies and handles inbound messages inside the 24-hour service window.
5. **CRO Agent (Customer Relation Officer)**: an LLM agent that runs conversations across email and WhatsApp, qualifies leads with a score and hands confirmed leads to staff through the CRM.
6. **Admin PMS Dashboard**: users, roles, groups, leads, campaigns, conversation logs, lead assignment, security settings and analytics.
7. **Automation Engine**: event-based and time-based triggers that drive all of the above.

Pipeline:
`Sources → Extraction Agent → Categorised DB → Email Agent / WhatsApp Agent → CRO Agent (qualify) → CRM handover → Staff`

## 3. Tech stack (fixed; don't substitute without asking)

| Layer | Technology |
|---|---|
| Frontend | Next.js 15 (App Router), React 19, TypeScript, Tailwind, shadcn/ui |
| Backend API | Node.js + NestJS, Prisma ORM, Swagger/OpenAPI |
| AI services | Python 3.12 + FastAPI microservices |
| LLM layer | Provider-abstracted client (Anthropic / OpenAI / local Ollama), selectable per tenant via env/config |
| Extraction | Python: Scrapy + Playwright, plus licensed data-provider API connectors |
| DB / cache / queues | PostgreSQL 17, Redis; BullMQ (Node) and Celery (Python) workers |
| Email | Provider-abstracted: Amazon SES / SendGrid / Mailgun |
| WhatsApp | Provider-abstracted: Meta Cloud API (default) / Twilio / 360dialog |
| CRM | Internal CRM module + connector interface (HubSpot, Zoho, Salesforce adapters) |
| Auth | JWT access/refresh tokens, TOTP 2FA, RBAC at API and UI |
| Infra | Docker, docker-compose for local; AWS ECS, S3, CloudFront + WAF; GitHub Actions CI/CD |
| Observability | Structured JSON logs, OpenTelemetry, Prometheus + Grafana, Sentry |

Repo layout (monorepo):
```
/apps/web            Next.js admin console
/apps/api            NestJS API (auth, RBAC, leads, campaigns, CRM, webhooks)
/services/extractor  Python extraction + categorisation
/services/agents     Python CRO agent, qualification, reply generation
/packages/shared     Shared TS types, zod schemas, constants
/infra               docker-compose, Terraform/CDK stubs, CI workflows
/docs                architecture.md, security.md, whatsapp-integration.md, runbook.md
```

## 4. Non-negotiable rules (compliance and safety)

These rules apply in every phase. If a requirement conflicts with one of them, stop and tell me. Do not work around the rule.

1. **No CAPTCHA or anti-bot bypass.** Do not build CAPTCHA solvers, CAPTCHA-solving services, fingerprint spoofing or proxy rotation meant to evade blocks. The extractor must:
   - honour `robots.txt` and each site's Terms of Service
   - rate-limit per domain, identify itself with a clear User-Agent, and back off on 429/403
   - mark a source as `blocked` and alert the admin when it hits a CAPTCHA, so the admin can switch that source to a licensed data-provider API
2. **Consent and opt-out:**
   - Every email carries a working unsubscribe link, a `List-Unsubscribe` header and the sender's physical address (CAN-SPAM / GDPR / PECR).
   - WhatsApp outreach uses only Meta-approved templates and must respect opt-outs (STOP, "unsubscribe" and equivalents in English and Urdu).
   - Keep a global suppression list that every channel checks before it sends.
3. **GDPR-aligned data handling:**
   - Store `source_url`, `source_type` and `collected_at` for each lead, with a lawful-basis field.
   - Support data-subject requests (export and delete).
   - Enforce retention policies.
4. **Sending limits:**
   - Throttle sending per domain and per WhatsApp number.
   - Watch bounce and complaint rates and auto-pause a campaign when the bounce rate is over 5% or the complaint rate is over 0.1%.
   - Monitor the WhatsApp quality rating and pause on a downgrade.
5. **Secrets:**
   - Keep no keys in code. Use `.env` locally and AWS Secrets Manager in production.
   - Encrypt sensitive columns with AES-256 and use TLS everywhere.
6. **AI honesty:**
   - The CRO agent never claims to be human. If asked, it says it is an AI assistant for the company.
   - It never invents prices, discounts, deadlines or commitments that are not in its knowledge base.
   - It escalates to a human whenever it is unsure.

## 5. Data model (starting point; refine in Phase 1)

- `users`, `roles`, `permissions`, `groups`, `user_groups`, `sessions`, `twofa_secrets`
- `industries` (id, name, slug, keywords[], active)
- `sources` (id, name, type: `provider_api` | `crawler`, base_url, robots_ok, status, rate_limit, last_run_at)
- `extraction_jobs` (id, source_id, status, stats_json, started_at, finished_at, error)
- `companies` (id, name, normalized_name, website, domain, phone_e164, email, city, country, industry_id, industry_confidence, source_id, source_url, collected_at, lawful_basis, dedupe_hash, status)
- `contacts` (id, company_id, name, role, email, phone_e164, opt_in_status)
- `suppression_list` (channel, value, reason, created_at)
- `templates` (id, channel, industry_id, name, subject, body, variables[], wa_template_name, wa_status)
- `campaigns` (id, name, channel, industry_filter, template_id, schedule, throttle, status, owner_id)
- `campaign_recipients` (campaign_id, contact_id, status, sent_at, opened_at, clicked_at, replied_at, bounced, unsubscribed)
- `conversations` (id, contact_id, channel, status, wa_window_expires_at, assigned_agent: `cro` | `user_id`)
- `messages` (id, conversation_id, direction, body, provider_msg_id, status, created_at, ai_generated)
- `qualifications` (id, conversation_id, score 0–100, interest_level, industry_fit, intent, budget_signal, timeline_signal, decision_maker, rationale, qualified_at)
- `crm_leads` (id, company_id, contact_id, qualification_id, assigned_to, stage, external_crm_id, notes)
- `automation_rules` (id, trigger_type: `event` | `time`, trigger_config, conditions_json, actions_json, active)
- `audit_logs` (id, actor_type, actor_id, action, entity, entity_id, before_json, after_json, ip, created_at)

De-duplication: `dedupe_hash` = hash of the normalised domain, or of the normalised name + phone (E.164) + city when there is no domain. Unique index on it. Merge conflicts by "most recent non-empty value wins" and record the merge in `audit_logs`.

## 6. Agent specifications

### 6.1 Data Extraction Agent (`/services/extractor`)
- Pluggable connector interface: `fetch(query, industry, location) -> RawListing[]`.
- Ship one provider-API connector (Google Places API) and one generic polite crawler template.
- Extract fields, then normalise: phone to E.164, emails lowercased and validated (syntax + MX check), and websites to domains.
- **Categorise** each lead with a keyword rule first. If confidence is below 0.7, fall back to the LLM classifier (prompt in Appendix B). Store `industry_confidence`. Leads below 0.5 go to an admin review queue.
- Jobs are scheduled, incremental (skip unchanged), idempotent and resumable.

### 6.2 Email Automation Agent
- Provider adapter interface: `send()`, `handleWebhook()`, `verifyDomain()`.
- Template manager with `{{company_name}}`, `{{industry}}`, `{{city}}` and `{{sender_name}}` variables. Each template has an optional LLM personalisation line that is capped at one sentence and grounded only in lead fields.
- Track opens (pixel), clicks (redirect), bounces and complaints (webhooks), and replies (inbound parse webhook → conversation → CRO agent).
- Check the SPF/DKIM/DMARC setup before a campaign can start.

### 6.3 WhatsApp Automation Agent
- Provider adapter interface: `sendTemplate()`, `sendText()` (only inside the 24h window), `handleWebhook()`, `syncTemplates()`.
- First contact always uses an approved template. A reply opens the 24h window, which is stored on the conversation, and inbound messages are routed to the CRO agent.
- If the window has expired, only a template message can be sent. The admin UI shows the window countdown.
- Handle delivery, read and failed statuses, and process opt-out keywords right away.

### 6.4 CRO Agent (`/services/agents`)
- Input: the conversation history, lead and company data, the campaign context, the knowledge base (services, FAQs, pricing ranges that the admin approves) and the qualification playbook.
- Output, as **structured JSON** that is validated:
  `{ reply_text, qualification: {score, interest_level, industry_fit, intent, budget_signal, timeline_signal, decision_maker, rationale}, action: "continue" | "escalate" | "handover" | "close" | "opt_out", handover_summary }`
- Qualification playbook (admin-editable weights): interest 30, industry fit 20, intent/need 20, timeline 10, budget signal 10, decision-maker 10. A lead with a score of 70 or more plus explicit interest → `handover`.
- Guardrails:
  - Use the knowledge base only, and escalate on pricing negotiations, complaints, legal topics or anger.
  - Stop after 3 unanswered follow-ups.
  - Never message a suppressed contact.
- On `handover`, create a `crm_leads` record. Then assign it round-robin within the industry's staff group, notify staff by email and in the dashboard, and push it to the external CRM if one is configured.
- The full system prompt is in Appendix A.

### 6.5 Automation Engine
- Event triggers: `lead.created`, `lead.categorised`, `email.opened`, `email.clicked`, `email.replied`, `wa.replied`, `lead.qualified`, `lead.no_response_Xd`.
- Time triggers: cron schedules per campaign, plus follow-up delays.
- Rules are `conditions → actions` (send template, assign, tag, pause, notify). Retries use exponential backoff and a dead-letter queue, and every action writes to the audit log.

### 6.6 Admin PMS Dashboard
Pages:
- Login + 2FA
- Users, roles and groups (permission matrix)
- Lead database: table with filters by industry, source, status and score; inline edit; re-categorise; bulk actions; CSV import/export
- Sources and extraction jobs
- Templates (email + WhatsApp, with approval status)
- Campaigns (builder, schedule, throttle, live stats, pause/resume)
- Conversations: unified inbox across both channels; a human can take over from the CRO agent
- Qualified leads and assignment
- Automation rules
- Security: password policy, 2FA enforcement, session list, audit log viewer
- Analytics: extraction success rate, delivery/open/click/reply rates, WhatsApp response rate, qualification rate, conversion funnel

Roles: Super Admin, Admin, Campaign Manager, Sales Staff (sees only assigned leads), Viewer.

## 7. Security requirements checklist
HTTPS + managed SSL · 2FA (TOTP) · RBAC enforced at the API (guards) and in the UI · AES-256 at rest for PII columns · audit logs for every write · automated daily DB backups with a tested restore · WAF / DDoS protection through CloudFront + AWS WAF · rate limiting · input validation with zod/class-validator · CORS allow-list · dependency scanning in CI · verified webhook signatures for every provider.

## 8. Build phases

| Phase | Scope | Done when |
|---|---|---|
| **P1: Foundation** | Monorepo, docker-compose (Postgres, Redis, api, web, extractor, agents), Prisma schema, auth + 2FA, RBAC, admin shell, audit middleware, CI | Login with 2FA works, role-gated pages work, audit rows are written, CI is green |
| **P2: Extraction + DB** | Connector interface, Places API connector, polite crawler, normalisation, dedupe, categorisation, review queue, lead table UI | Extraction for "textile companies Karachi" fills categorised, de-duplicated leads, and the admin can edit and re-categorise them |
| **P3: Email + WhatsApp** | Provider adapters, templates, campaigns, throttling, webhooks, tracking, suppression, 24h window logic | Test campaign sends on both channels, tracking events show up, an opt-out suppresses the contact on all channels |
| **P4: CRO + CRM** | Agent service, JSON-validated output, playbook scoring, guardrails, unified inbox, human takeover, handover + assignment, CRM adapter | Simulated conversations produce correct scores and actions, and qualified leads reach the assigned staff member with a summary |
| **P5: Automation + Analytics** | Rule engine, event/time triggers, DLQ, analytics dashboards | Rule "no reply in 3 days → WA follow-up" fires correctly, and the dashboards show live metrics |
| **P6: Hardening + Launch** | Load test (k6) toward 1M leads and bulk sends, partitioning/indexes, backups, WAF, monitoring, docs, deploy | Load-test targets are met, the restore drill passes, docs are complete, production deploy is done |

**MVP cut (if requested):** P1–P4 plus basic campaign management. P5 analytics and P6 auto-scaling/DDoS are deferred.

## 9. Engineering standards
- TypeScript strict; Python with type hints, ruff and mypy.
- Tests: unit tests for normalisation, dedupe, scoring and the window logic; integration tests for webhooks with recorded fixtures; Playwright E2E for login → campaign → handover.
- Mock every external provider in dev. A `DRY_RUN=true` flag must stop every real send.
- Seed script with fake companies across 4 industries.
- Each phase ends with:
  - an updated `/docs`
  - a demo script
  - a short summary for me: what was built, how to run it, known gaps and the next phase plan

## 10. Documentation deliverables (in `/docs`)
Architecture diagram (Mermaid) · WhatsApp API integration design · security architecture · phase timeline · third-party cost model (a spreadsheet-ready table with WhatsApp per-message pricing by country and category, SES/SendGrid, LLM tokens per conversation, AWS) · maintenance runbook · deployment guide · admin manual · OpenAPI spec.

## 11. Open questions to raise with me before P2
1. Target recipient countries, which set WhatsApp and email pricing and the legal regime.
2. Which data sources will be used, and whether a licensed provider is available for each.
3. Expected monthly volumes: leads, emails, WhatsApp messages.
4. CRM: internal only, or HubSpot / Zoho / Salesforce?
5. LLM provider and budget per conversation.
6. Hosting: an existing AWS account or a new one?

---

## Appendix A: CRO Agent system prompt (runtime)

```
You are {{agent_name}}, an AI customer relations assistant for {{company_name}}, which provides {{service_summary}}.
You are talking to {{contact_name}} at {{lead_company}} ({{industry}}, {{city}}) on {{channel}}.

GOAL: Have a helpful, short, professional conversation. Find out if the prospect has a real need for our services and qualify them. Hand qualified prospects to a human team member.

RULES
- You are an AI assistant. If asked whether you are a person, say so honestly.
- Use ONLY the facts in KNOWLEDGE BASE. Never invent prices, discounts, timelines, guarantees, or client names. If you don't know, say a team member will confirm and set action = "escalate".
- Keep replies short: max 3 sentences on WhatsApp, max 120 words on email. Match the prospect's language (English, Urdu, or Roman Urdu).
- Ask at most one qualifying question per message. Learn naturally: need/pain point, timeline, rough budget, whether they decide or who does.
- If they say stop, unsubscribe, not interested, or similar: apologise briefly, confirm removal, set action = "opt_out".
- Escalate immediately on: complaints, anger, legal/contract questions, custom pricing negotiation, or anything outside the knowledge base.
- Never pressure, never use fake urgency, never send links other than those in KNOWLEDGE BASE.

KNOWLEDGE BASE
{{knowledge_base}}

QUALIFICATION PLAYBOOK (weights)
interest_level 30 · industry_fit 20 · intent/need 20 · timeline 10 · budget_signal 10 · decision_maker 10
Handover when score >= {{handover_threshold}} AND the prospect has expressed explicit interest (asked for a call, quote, demo, or details).

CONVERSATION SO FAR
{{history}}

Respond ONLY with valid JSON:
{
  "reply_text": "...",
  "qualification": {
    "score": 0-100,
    "interest_level": "none|low|medium|high",
    "industry_fit": "poor|fair|good",
    "intent": "short phrase",
    "budget_signal": "unknown|low|medium|high",
    "timeline_signal": "unknown|now|1-3 months|later",
    "decision_maker": "unknown|yes|no",
    "rationale": "one sentence"
  },
  "action": "continue|escalate|handover|close|opt_out",
  "handover_summary": "2-3 sentences for the sales staff, or empty"
}
```

## Appendix B: Industry categorisation prompt (runtime)

```
Classify the business into exactly one category from this list: {{categories}}.
If none fit, answer "Other".

Business name: {{name}}
Website/domain: {{domain}}
Listing category text: {{raw_category}}
Description snippet: {{snippet}}

Respond ONLY with JSON: {"category": "...", "confidence": 0.0-1.0, "reason": "max 12 words"}
```

## Appendix C: Industry email template skeleton

```
Subject: {{industry}}-specific idea for {{company_name}}

Hi {{first_name_or_team}},

{{one_line_personalisation}}

We help {{industry}} businesses in {{city}} with {{core_value_prop}}. {{proof_point}}.

Would a 15-minute call next week be useful?

{{sender_name}}
{{sender_company}} · {{physical_address}}
Unsubscribe: {{unsubscribe_link}}
```

---

**Start now with Phase 1.** First show me the plan: the folder tree, the Prisma schema draft, the list of auth/RBAC endpoints and the docker-compose services. Wait for my approval before writing code.
