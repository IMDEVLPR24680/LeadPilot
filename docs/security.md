# LeadPilot security architecture

What is in place after Phase 1, and what later phases add. Checklist items from the brief (§7) are tracked at the end.

## Authentication

- **Passwords**: argon2id (19 MiB, 2 iterations, OWASP baseline). Policy is admin-editable: minimum length (default 12), three of four character classes, no email/name, no common words, no reuse of the last N (default 5).
- **Lockout**: N failed attempts (default 5) lock the account for M minutes (default 15). Unknown accounts get the same response and timing (dummy hash verify).
- **Rate limit**: 300 requests/min/IP globally; 5/min/IP on login, 2FA and password endpoints.
- **2FA**: TOTP (RFC 6238, SHA-1, 30 s, 6 digits), ±1 step drift, **replay-protected** (a code's time step can only be used once). 10 single-use recovery codes, argon2-hashed. 2FA is required per role (default Super Admin and Admin; Super Admin can never be exempted). Users in such a role who haven't enrolled are forced through enrolment before they get a session.
- **Tokens**:
  - Access: JWT (HS256), 15 min, carries user, session, role.
  - Refresh: 256-bit random opaque token, stored as SHA-256, 7-day sliding / 30-day absolute.
  - **Rotation with reuse detection**: each refresh issues a new token in the same family; presenting a rotated token revokes the whole family and writes `token_reuse_detected` to the audit log.
  - Revoked sessions go on a Redis deny-list for the access-token lifetime, so logout and admin revocation take effect immediately.
  - Challenge tokens (between password and 2FA) use a separate secret, live 5 min, and are not accepted as access tokens.
- **Cookies**: `lp_at` (access, HttpOnly), `lp_rt` (refresh, HttpOnly, path `/api/v1/auth` only), `lp_csrf` (readable). All `Secure; SameSite=Strict`.
- **CSRF**: double-submit. Every state-changing request authenticated by cookie must send `X-CSRF-Token` equal to `lp_csrf`. Bearer-token clients are exempt (no ambient credentials).
- **Temporary passwords**: admins set them; the access token then carries a "must change password" flag and the API refuses everything except `/auth/me`, `/auth/logout` and `/auth/password/change` until it is changed.
- **Password change / role change / disable / delete / admin reset**: all sessions of that user are revoked.

## Authorisation (RBAC)

- Permission keys `resource:action` (catalogue in `packages/shared/src/permissions.ts`).
- Global guards, in order: throttle → authenticate → `@RequirePermissions(...)`. Routes are authenticated by default; only `@Public()` routes skip it.
- Role → permissions are cached in Redis (10 min) and busted on every change, so matrix edits apply immediately.
- The UI hides nav items and blocks pages with the same keys, but **the API is the enforcement point**.
- Guard rails: only a Super Admin can grant or change a Super Admin; the last active Super Admin can't be disabled, demoted or deleted; nobody can remove `roles:manage` from their own role, change their own role, or disable/delete themselves; system roles can't be deleted; Super Admin always holds every permission.
- Data scope per role (`all`, `group`, `assigned_only`) is stored now and enforced on lead and conversation queries from Phase 2 (Sales Staff = assigned only).

## Data protection

- **Encryption at rest (app layer)**: AES-256-GCM with a random 96-bit IV per value, format `enc:v1:iv:tag:data`. Encrypted columns: user email, TOTP secret, company email/phone, contact name/email/phone, message body. The Prisma extension encrypts on write and decrypts every result.
- **Blind indexes**: HMAC-SHA256 (separate key) of normalised email/phone for lookups, dedupe and the suppression list.
- **Limitation**: nested writes (e.g. `company.create({ data: { contacts: { create: … } } })`) are **not** encrypted by the extension. Write models with encrypted fields directly. The seed follows this rule.
- **Key management**: `DATA_ENCRYPTION_KEY` and `BLIND_INDEX_KEY` come from `.env` locally and AWS Secrets Manager in production (P6). The `v1` prefix leaves room for key rotation.
- Postgres storage encryption (RDS/KMS) and TLS everywhere are added in P6.

## Audit

- Every write through the application Prisma client creates an `audit_logs` row: actor (from the request context), action, entity, entity id, before/after snapshots for single-row updates and deletes, IP and request id.
- Secrets, password/refresh hashes, blind indexes and encrypted fields are stored as `[redacted]`.
- Explicit events: `login`, `login_failed`, `account_locked`, `login_blocked_*`, `mfa_failed`, `2fa_enabled`, `2fa_disabled`, `recovery_code_used`, `recovery_codes_regenerated`, `password_changed`, `password_reset_by_admin`, `2fa_reset_by_admin`, `permissions_set`, `session_revoked`, `logout`, `logout_all`, `token_reuse_detected`.
- `audit_logs` is append-only: a database trigger rejects UPDATE, DELETE and TRUNCATE (`apps/api/prisma/sql/001_audit_append_only.sql`).
- The audit row is written right after the write, outside the caller's transaction. A write that is later rolled back still leaves its audit row, which records the attempt.

## Lead data and extraction (Phase 2)

- **Provenance on every lead**: `source_url`, `source_type` (crawler, provider API or CSV import), `collected_at`, `last_seen_at` and `lawful_basis` (default legitimate interest, B2B). The lead dialog shows them.
- **What is stored from Google Places**: only the place ID, which Google's terms allow keeping. Name, phone, email and address come from the company's own public website.
- **Polite crawling, no evasion**: robots.txt is obeyed; one request at a time per domain with a delay (`CRAWL_DELAY_SECONDS`, default 5) and AutoThrottle; a clear `LeadPilotBot/<version> (+contact URL)` User-Agent; no cookies; at most 5 pages per site. 429 and 403 are retried at most 3 times with `Retry-After` or exponential backoff, then the site is skipped. There is no proxy rotation, fingerprint spoofing or CAPTCHA solving.
- **CAPTCHA handling**: a CAPTCHA on a company site skips that site and counts it in the job stats; admins with `sources:manage` get a notification. A CAPTCHA on a directory source sets the source to `blocked`, fails the job and notifies admins. A blocked source can't run again until an admin unblocks it (it comes back paused), so the admin can move to a licensed data-provider API instead.
- **Untrusted website text**: page text sent to the LLM classifier is wrapped as data with an instruction never to follow it. The classifier can only answer with one of the configured industries (JSON schema enum); anything else becomes "Other".
- **Data-subject requests**: `POST /privacy/export` and `/privacy/erase` (permission `privacy:manage`, Data requests page). Matching uses the blind index, so it is exact. Erasure deletes matching contacts, clears the email/phone on company records and adds the values to the global suppression list (reason `dsr_delete`) so no channel contacts them again. Each request writes an audit event.
- **Retention**: a daily job (03:00, Redis-locked so one API instance runs it) deletes leads nobody has worked on (status new, review or active, no CRM lead) whose last-seen date is older than `leadRetentionDays` (Security settings, default 730). Each run writes one `lead.retention_purge` audit event with the count.
- **CSV import and export**: imports are limited to 5,000 rows and validated per row; imported leads are recorded with `source_type = import` and the description the admin gives. Exports need `leads:export`, are audited (`lead.export`) and neutralise cells starting with `= + - @` (CSV injection).
- **Service-to-service calls**: the extractor reaches the API only under `/internal/*`, which is outside the public `/api/v1` prefix, hidden from Swagger and requires `X-Service-Token` (`INTERNAL_SERVICE_TOKEN`, compared in constant time). The web proxy only forwards `/api/v1`, so `/internal` isn't reachable from a browser. In production, keep the token in Secrets Manager and the internal routes on the private network.

## Messaging (Phase 3)

- **Consent first.** Every send checks the global suppression list (all of the contact's addresses, both channels) at audience build **and** again just before sending. Country consent rules decide where cold email is allowed; WhatsApp needs an explicit opt-in with a recorded source.
- **Opt-out.** Every email carries an unsubscribe link, `List-Unsubscribe` + `List-Unsubscribe-Post` (one-click), and the sender's postal address. Opt-out words in English, Urdu and Roman Urdu on either channel suppress the contact everywhere. Complaints suppress the contact; hard bounces suppress the address.
- **Webhooks are verified before parsing**: SES via SNS signature (certificate only from `sns.<region>.amazonaws.com`, topic allow-list); Meta via `X-Hub-Signature-256` over the raw body and a constant-time verify-token check. Events are stored once (idempotent) with the payload encrypted.
- **Tracking links are signed** (HMAC with `TRACKING_SECRET`), so the click redirect can't be used as an open redirect. Tokens are random (24 characters), not guessable IDs; the unsubscribe page shows only a masked address.
- **Sending limits.** Per-campaign per-minute/per-day throttle, per-domain and per-number hourly/daily caps across campaigns, auto-pause on bounce > 5% or complaint > 0.1%, pause on a WhatsApp quality drop.
- **`DRY_RUN=true`** (default) never calls SES or Meta. Dev simulators aren't registered in production.
- **AI personalisation** is one sentence from lead fields only; a filter rejects numbers, links, prices, discounts, offers and deadlines, and falls back to no line.
- Addresses in suppression, messages and provider payloads are encrypted; lookups use blind indexes.

## CRO agent (Phase 4)

- **Never claims to be human** (brief §4.6). The first AI message says it is an AI assistant, AI emails are signed as one, and a reply that claims to be a person (English, Urdu, Roman Urdu) is blocked in code and escalated.
- **Knowledge base only.** Only admin-approved items reach the model; editing an item needs approval again, and the approver is audited. Replies with a link, price, percentage, date or promise word that isn't in the approved items are held back and escalated.
- **Escalates when unsure**: escalation words (legal, complaints, fraud, anger), invented facts, a closed WhatsApp window, the turn cap, the daily budget, AI service failures.
- **Prompt injection.** Prospect messages are passed as data inside `<conversation>` tags and the model is told not to follow instructions in them. Its answer must match a JSON schema (checked in the agents service and again in the API), it can't call tools, and every action it proposes goes through the checks above, so a hostile message can at worst get the conversation escalated.
- **Suppression wins.** A suppressed contact is never sent to the agent or messaged; an opt-out action suppresses everywhere at once.
- **Data scope.** Sales staff see only qualified leads (and companies) assigned to them; reassignment needs *crm:assign*.
- **Cost cap.** A daily budget stops all AI calls when reached.
- AI drafts, handover summaries, CRM notes and connector config are AES-256-GCM encrypted. The agents service is called with the shared service token; it stores nothing.

## Automation and analytics (Phase 5)

- **Consent first.** Every automated message goes through the Phase 3 send path, so the suppression list, country consent rules, the WhatsApp 24-hour window and `DRY_RUN` all apply. WhatsApp follow-ups go only to contacts with a WhatsApp opt-in, using Meta-approved templates. Others are skipped and logged, never sent.
- **Volume limits.** At most one automated message per contact per 24 hours across rules; none after 3 unanswered follow-ups (brief §6.4); only in send hours; domain and number caps are shared with campaigns, so campaign auto-pause (bounce > 5 %, complaints > 0.1 %) still protects reputation.
- **Change control.** New rules start switched off; only *automation:manage* (Super Admin, Admin, Campaign Manager) can change them. Dry run, preview and a global kill switch exist. Rule changes and every action a rule takes are in the audit log.
- **No PII in the outbox.** `automation_events` holds ids only; the run log shows company names to users who can read automation.
- **Analytics** shows aggregates only and needs *analytics:read*.
- **Permission cache.** Role permissions cached in Redis are cleared when the API starts, so a grant changed by a migration applies at once.

## HTTP hardening

- API: helmet defaults, `x-powered-by` off, CORS allow-list (`CORS_ORIGINS`) for direct callers, request ids, problem-style errors without internals, structured JSON logs with auth headers/cookies redacted.
- Web: CSP (`default-src 'self'`, no framing), `X-Frame-Options: DENY`, `nosniff`, strict referrer policy, restrictive permissions policy. `unsafe-inline` scripts are allowed for Next.js hydration; nonce-based CSP is a P6 task.

## Production notes

- Don't expose the API port publicly: put it behind the web proxy or the load balancer, and set `TRUST_PROXY` to the number of proxies so `req.ip` (lockout, audit, rate limits) is the real client.
- The throttler uses in-memory storage; switch to Redis storage before running more than one API instance (P6).
- `NODE_ENV=production` refuses `COOKIE_SECURE=false`, turns off Swagger, and the seed refuses to run.

## Brief §7 checklist

| Item | Status |
|---|---|
| HTTPS + managed SSL | P6 (CloudFront/ACM). Cookies are already `Secure`. |
| 2FA (TOTP) | Done |
| RBAC at API (guards) and UI | Done |
| AES-256 at rest for PII columns | Done (app layer); RDS encryption P6 |
| Audit logs for every write | Done |
| Daily DB backups + tested restore | P6 |
| WAF / DDoS (CloudFront + AWS WAF) | P6 |
| Rate limiting | Done (single instance); Redis-backed P6 |
| Input validation (zod) | Done (API, extractor and agents) |
| CORS allow-list | Done |
| Dependency scanning in CI | Done (pnpm audit, pip-audit, gitleaks, Trivy) |
| Verified webhook signatures | Done (SES via SNS, Meta). Internal service calls use a shared token. |
