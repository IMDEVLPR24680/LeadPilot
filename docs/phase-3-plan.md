# LeadPilot: Phase 3 (Email + WhatsApp) plan

Status: **built** (2026-12-19). Sending identity and domain are still placeholders; live SES and Meta are untested. See [phase-3-demo.md](phase-3-demo.md).

Decisions (2026-12-19): WhatsApp **Option A** (opt-in only; email is the cold channel) · email provider **Amazon SES** · sending identity to be given **now** (see §1.3) · conservative **country rules** accepted, to be checked before the first live send.

Done when (from the brief): a test campaign sends on both channels, tracking events show up, and an opt-out suppresses the contact on all channels.

## 1. Decisions I need from you

### 1.1 WhatsApp needs opt-in first (conflicts with cold outreach)

WhatsApp's Business Messaging Policy only lets a business message people who gave it their number **and** opted in to WhatsApp messages from it. A phone number found on a company website is not an opt-in. Cold template messages to extracted leads would break that policy, and Meta restricts or bans numbers that do it (people block or report, and the quality rating drops). The brief's rule 2 ("Meta-approved templates only") doesn't cover this, so I'm raising it as a conflict instead of working around it.

| Option | What it means |
|---|---|
| **A. WhatsApp after opt-in (recommended)** | Email is the cold channel. Outreach emails can carry a "Chat with us on WhatsApp" click-to-chat link. A contact counts as opted in when they message us first, tick a WhatsApp option on the unsubscribe/preferences page, or an admin records an opt-in with its source. WhatsApp campaigns only include opted-in contacts; everyone else is skipped and counted as "no opt-in". |
| B. Inbound WhatsApp only | No outbound WhatsApp campaigns at all; WhatsApp is only for prospects who message us. Simpler, but loses follow-up templates for opted-in contacts. |

There is no compliant option for cold WhatsApp messages to extracted numbers.

### 1.2 Email provider

**Amazon SES (recommended)**: you're opening a new AWS account anyway, and it's the cheapest at your volume. I'd build the SES adapter fully, plus SMTP (Mailpit, for dev) and a mock for tests. SendGrid and Mailgun get the same interface but stay unbuilt until someone needs them. A new SES account starts in the sandbox: you request production access in the AWS console, which takes about a day.

### 1.3 Sending identity

These are needed before a real send; placeholders are fine until then.
- **Sending domain**: a separate outreach domain or subdomain (for example `mail.yourcompany.com`), so cold-email reputation can't hurt your main domain's mail.
- **Sender name and company name**.
- **Physical postal address**: CAN-SPAM and PECR require it in every email.

### 1.4 Country rules for cold email

You said "most countries". Rules differ: in some countries cold B2B email is allowed if it carries an opt-out (US, UK corporate addresses), while others expect prior consent (Germany, for example). I'll add an admin-editable rule per country and channel: *allowed with opt-out*, *consent required*, or *blocked*. The defaults will be conservative: *consent required* wherever I'm unsure, and WhatsApp is always *consent required*. Contacts in a consent-required country are skipped unless they're opted in. **This is not legal advice**: please have someone check the defaults before the first live campaign.

### 1.5 WhatsApp account (only for live WhatsApp)

A Meta Business account (business verification), a WhatsApp Business Account, a phone number not already used on WhatsApp, and a system-user access token. Dev and tests use a mock and a built-in simulator, so this can wait.

## 2. How sending works

```mermaid
flowchart LR
  C[Campaign launch] --> B[Build recipients<br/>audience filter]
  B --> F{Checks per recipient}
  F -->|suppressed / no consent / no address| SK[skipped, counted]
  F -->|ok| Q[(BullMQ queue<br/>send-email / send-whatsapp)]
  Q --> T[Throttle<br/>per domain / per WA number]
  T --> P[Provider adapter<br/>SES · SMTP · Meta · mock]
  P -. webhooks, signed .-> W[Webhook endpoint]
  W --> E[(provider_events<br/>idempotent)]
  E --> R[Recipient status, stats]
  E --> S[Suppression on bounce,<br/>complaint, opt-out]
  E --> CV[Conversation + messages<br/>on reply]
  R --> AP{Bounce > 5% or<br/>complaint > 0.1%?}
  AP -->|yes| PA[Auto-pause + notify]
```

- **Worker**: a new `api-worker` process (same image as the API, `node dist/worker.js`) runs the BullMQ queues: sends, webhook processing, stats roll-up and the auto-pause check. The API only enqueues work.
- **Recipients are contacts.** Extraction stores email and phone on the company, so when a campaign is built, a company without contacts gets a "General enquiries" contact holding its published email and phone. Later stages (conversations, CRM) then work the same way for every lead.
- **Checks before every send, in the worker, right before the provider call**:
  1. Global suppression list (email and phone, every channel).
  2. Contact opt-in status and the country rule.
  3. WhatsApp: approved template, or an open 24-hour window for free text.
  4. Campaign still running.

  A send that fails a check is recorded as `skipped_*` with the reason.
- **`DRY_RUN=true` (the default)**: real provider adapters refuse to start. Email can only go to SMTP on the Mailpit host, and WhatsApp only to the mock. The API logs a "DRY RUN" banner at startup, and the console shows it in the header.

## 3. Email

- **Adapter interface**: `send()`, `handleWebhook()`, `verifyDomain()`. Adapters: `ses` (SES v2; events via an SNS configuration set), `smtp` (dev, Mailpit), `mock` (tests).
- **Templates**: subject plus body (Markdown → HTML and plain text) with `{{company_name}}`, `{{industry}}`, `{{city}}`, `{{sender_name}}` and `{{first_name_or_team}}`. Unknown variables are rejected when the template is saved. One seeded template per industry, from Appendix C.
- **Personalisation line (optional per template)**: the agents service writes one sentence from the lead's own fields only (name, industry, city, website title). It's checked after generation: one sentence of at most 30 words, with no numbers, prices, links or promises. If the check fails, the line is left out. Created once per recipient and stored, so the preview matches what's sent.
- **Compliance in every email**:
  - The footer carries the physical address and an unsubscribe link.
  - `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers (RFC 8058, needed by Gmail and Yahoo).
  - The unsubscribe page works without signing in, and one click suppresses the contact on **all** channels.
- **Tracking**:
  - Opens: a 1×1 pixel `/t/o/{token}`. Reported as "approximate", because Apple Mail and some security scanners load pixels.
  - Clicks: a redirect via `/t/c/{token}`. The destination is signed (HMAC), so the endpoint can't be used as an open redirect.
  - Bounces, complaints and deliveries come from SES events.
  - The tracking endpoints are public, rate-limited and outside `/api/v1`.
- **Replies**:
  - Reply-To is `reply+{token}@reply.<your domain>`.
  - SES receiving → SNS → webhook. The reply is matched to its recipient, a conversation and an inbound message are created, and the recipient is marked replied. (The CRO agent answers in Phase 4.)
  - In dev, a "simulate reply" button on the recipient row posts a recorded payload.
- **Domain check before launch**: DNS lookups for SPF (includes the provider), DKIM (the provider's selector records) and DMARC (`_dmarc` record present, any policy). An email campaign can't launch until all three pass. The status shows on the Sending settings page.

## 4. WhatsApp

- **Adapter interface**: `sendTemplate()`, `sendText()`, `handleWebhook()`, `syncTemplates()`. Adapters: `meta` (Cloud API, default) and `mock`. Twilio and 360dialog use the same interface but aren't built yet.
- **Templates**:
  - Created in LeadPilot, then submitted to Meta (or linked to an existing Meta template by name and language).
  - `syncTemplates()` and the `message_template_status_update` webhook keep the status current.
  - Only approved templates can be selected in a campaign.
- **24-hour window**:
  - Every inbound message sets `wa_window_expires_at` to the received time plus 24 hours.
  - `sendText()` checks the window in the worker and refuses outside it. Only a template can be sent then.
  - The conversation view shows a countdown and switches the composer to "template only" when the window closes.
- **Opt-out keywords**:
  - Matched on the whole message or its first words, ignoring case and diacritics, in English, Urdu and Roman Urdu. For example: STOP, unsubscribe, opt out, بند کریں, ان سبسکرائب, band karo, band karein, mat bhejo.
  - The list is admin-editable.
  - On a match, the contact is suppressed on all channels at once and gets one confirmation message (allowed inside the window).
  - Softer phrases like "not interested" are left to the CRO agent in Phase 4.
- **Statuses**: sent, delivered, read and failed update the message and the recipient. Error codes that mean "not on WhatsApp" or "blocked" mark that number unreachable.
- **Quality rating**:
  - The `phone_number_quality_update` webhook plus a daily poll.
  - On any downgrade (from GREEN, or a messaging-limit cut), every running WhatsApp campaign on that number pauses and admins are notified.
- **Webhook security**:
  - `X-Hub-Signature-256` is checked against the app secret on every POST.
  - The GET verification uses the verify token.
  - SES/SNS messages are checked against Amazon's signing certificate (only from the `sns.<region>.amazonaws.com` host).
  - Events are stored by provider event id, so repeated webhooks are ignored.
- **Dev WhatsApp simulator**: a dev-only console page that sends signed, Meta-shaped webhooks: inbound messages from a lead's number, delivery and read statuses, quality changes. It's turned off when `NODE_ENV=production`.

## 5. Campaigns

- **Builder**:
  - Name and channel; template.
  - Audience: industries, countries, cities, lead status, minimum category confidence, "has email / has WhatsApp opt-in", and leave out anyone contacted in the last N days.
  - Schedule: start time, campaign time zone, send window (hours and days).
  - Throttle: per minute and per day.
  - Preview: how many recipients, how many will be skipped and why, and a rendered sample message.
- **Launch** needs `campaigns:launch`, plus a passing domain check (email) or an approved template (WhatsApp).
- **Throttling**:
  - Each campaign has its own limits.
  - On top of that, a global cap per sending domain and per WhatsApp number covers all campaigns, using a Redis token bucket.
  - Defaults for a new domain (warm-up): 20 per hour, 100 per day. Admins can raise them.
- **Auto-pause**:
  - Checked after every event and every minute.
  - Bounce rate above 5% (once at least 20 emails have been sent) or complaint rate above 0.1% pauses the campaign. The reason is recorded and admins are notified.
  - At your volume, a single complaint pauses a campaign; that's intended.
  - Resuming needs `campaigns:launch` and is audited.
- **Live stats**: sent, delivered, opened, clicked, replied, bounced, complaints, unsubscribed and skipped (by reason), refreshed every few seconds while the campaign runs.
- **One step per campaign.** "No reply in 3 days → follow-up" rules arrive with the automation engine in Phase 5.

## 6. Data model changes

| Table | Change |
|---|---|
| `templates` | Add `body_format`, `footer_override`, `wa_category` (marketing/utility), `wa_components` (JSON), `wa_rejected_reason`, `active` |
| `campaigns` | Add `audience` (JSON, replaces `industry_filter`), `timezone`, `send_window`, `sending_domain_id`, `wa_number_id`, `started_at`, `completed_at`, `stats` (JSON counters), `launched_by` |
| `campaign_recipients` | Add `id`, `tracking_token` (unique), `address_hash`, `personalisation`, `skip_reason`, `failure_reason`, `read_at`, `complained_at`, `unsubscribed_at`. Statuses gain `skipped_no_consent`, `skipped_no_address`, `bounced` |
| `contacts` | Add `opt_in_source`, `opt_in_at`, `wa_opt_in_status` (email and WhatsApp consent tracked separately) |
| `conversations` | Add `last_inbound_at`, `campaign_id` |
| `messages` | Add `template_id`, `campaign_id`, `error`, `channel_meta` (JSON) |
| `suppression_list` | Add `source` (campaign, webhook, keyword, admin, dsr) and `contact_id` |
| **new** `sending_domains` | domain, provider, SPF/DKIM/DMARC status, `checked_at`, hourly and daily caps |
| **new** `wa_numbers` | phone_number_id, display number, quality rating, messaging limit, status, hourly and daily caps |
| **new** `provider_events` | provider, event id (unique), type, provider_msg_id, occurred_at, payload (PII fields encrypted), processed_at, error |
| **new** `consent_rules` | country (or `*`), channel, mode |
| **new** `opt_out_keywords` | keyword, language |

Settings (sender name, company, physical address, reply domain) go in a new `sending_settings` row. Provider credentials stay in `.env` / Secrets Manager, never in the database.

New permissions: `channels:manage` (sending settings, domains, WhatsApp numbers, consent rules), `suppression:read` and `suppression:manage`. Campaign Manager gets `suppression:read`.

## 7. API endpoints (prefix `/api/v1` unless noted)

| Area | Endpoints |
|---|---|
| Templates | `GET/POST /templates`, `GET/PATCH/DELETE /templates/:id`, `POST /templates/:id/preview` (with a lead), `POST /templates/:id/submit` (WhatsApp → Meta), `POST /templates/sync` |
| Campaigns | `GET/POST /campaigns`, `GET/PATCH /campaigns/:id`, `POST /campaigns/:id/audience-preview`, `POST /campaigns/:id/launch\|pause\|resume\|cancel`, `GET /campaigns/:id/recipients`, `GET /campaigns/:id/stats` |
| Conversations (basic) | `GET /conversations`, `GET /conversations/:id`, `POST /conversations/:id/messages` (human reply: text in window, template outside) |
| Suppression | `GET /suppression` (channel, reason, date; values are only hashed, so search is exact match), `POST /suppression`, `DELETE /suppression/:id` (audited, `suppression:manage`) |
| Channels | `GET/PUT /channels/settings`, `GET/POST /channels/domains`, `POST /channels/domains/:id/check`, `GET /channels/wa-numbers`, `GET/PUT /channels/consent-rules`, `GET/PUT /channels/opt-out-keywords` |
| Contacts | `POST /leads/:id/contacts`, `PATCH /contacts/:id` (including opt-in with source) |
| Public, outside the prefix | `GET /t/o/:token`, `GET /t/c/:token`, `GET/POST /u/:token` (unsubscribe and preferences page), `POST /webhooks/ses`, `GET/POST /webhooks/whatsapp` |
| Dev only | `POST /dev/simulate/email-reply`, `POST /dev/simulate/whatsapp` |

## 8. Admin console

- **Templates**: list by channel and industry; editor with a variable picker and a live preview against a chosen lead; WhatsApp approval status badges and a Sync button.
- **Campaigns**: list with status and key rates; builder (audience → template → schedule and throttle → review); detail with live stats, recipient table, pause/resume/cancel and the auto-pause reason.
- **Conversations**: the inbox basics — list across both channels, thread view, window countdown, human reply. The CRO agent, takeover and assignment come in Phase 4.
- **Suppression list** and **Sending settings** (identity, domains with DNS status and the records to add, WhatsApp numbers with quality rating, consent rules, opt-out keywords).
- **WhatsApp simulator** (dev only). A "DRY RUN" badge in the header.

## 9. Tests

- **Unit**: template rendering and variable checks; personalisation line checks; opt-out keyword matching (English, Urdu, Roman Urdu, false positives such as "stop by our booth"); 24h window logic; token-bucket throttle; auto-pause thresholds including minimum sample; tracking token and signed-redirect checks; country rule resolution.
- **Webhook integration, with recorded fixtures**: SES via SNS (delivery, bounce, complaint, inbound reply, subscription confirmation); Meta (inbound text, statuses, template status, quality update). Bad signatures are rejected, and repeated events are ignored.
- **API e2e**:
  - Campaign build skips suppressed, unconsented and address-less contacts.
  - Sends go through the mock providers; events update the stats.
  - Bounces push the campaign over 5%, and it auto-pauses.
  - An unsubscribe link suppresses email **and** WhatsApp; a STOP on WhatsApp suppresses email too.
  - `sendText` outside the window is refused.
  - RBAC for every new endpoint.
- **Playwright**: build and launch an email campaign (dry run) → the email arrives in Mailpit with `List-Unsubscribe` → open, click, unsubscribe → the contact is suppressed on both channels → stats show it. WhatsApp: the simulator sends an inbound message → the window countdown appears → reply → the simulator sends STOP → suppressed.

## 10. Docs

- `docs/whatsapp-integration.md` (a brief deliverable): setup, templates, the window, opt-in, quality and webhooks.
- `docs/cost-model.md` (a brief deliverable): a spreadsheet-ready table, with WhatsApp prices by country and category, SES, LLM tokens per conversation and AWS, taken from the providers' current rate cards with the date checked.
- Runbook additions: DNS records, SES production access, Meta setup, what to do when a campaign auto-pauses.
- `docs/phase-3-demo.md`; updates to security.md and architecture.md.

## 11. Cost at your volume (~100 leads a month)

SES costs a few cents a month. WhatsApp costs depend on the recipient's country and the template category (marketing costs the most). With opt-in only (option A), WhatsApp volume will be small. The exact figures go in the cost model (§10).

## 12. What I need from you

1. **WhatsApp opt-in (§1.1)**: Option A or B.
2. **Email provider (§1.2)**: SES as recommended, or another.
3. **Sending identity (§1.3)**: domain, sender name, company name and physical address now, or placeholders until go-live.
4. **Country rules (§1.4)**: OK with conservative defaults that you'll have checked before the first live send?
5. Then your **"go"**.
