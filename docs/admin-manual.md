# Admin manual

One section per console page, in the order of the sidebar. Each heading gives the permission
that shows the page. The deeper guides are [cro-agent.md](cro-agent.md),
[automation.md](automation.md), [analytics.md](analytics.md) and
[whatsapp-integration.md](whatsapp-integration.md); operations are in the [runbook](runbook.md).

## Roles

| Role | For | Sees |
|---|---|---|
| Super Admin | The owner. Everything, including roles and security settings | All data |
| Admin | Runs the platform day to day; cannot change roles or security settings | All data |
| Campaign Manager | Leads, templates, campaigns, the inbox, automation rules, analytics | All data |
| Sales Staff | Works the qualified leads assigned to them | Only their assigned leads and conversations |
| Viewer | Read-only, without security and the audit log | All data |

Super Admins and Admins must use 2FA (Security settings can require it for more roles).
Roles & permissions shows the full matrix; custom roles can be added there.

## Signing in

- **First sign-in** with a temporary password asks for a new one (at least 12 characters).
- **2FA**: scan the QR code with an authenticator app (Google Authenticator, 1Password,
  Microsoft Authenticator) and keep the recovery codes somewhere safe. Each code works once.
- **Lost phone**: sign in with a recovery code, then set up 2FA again under *Sign-in & 2FA*.
  No recovery codes left: an Admin resets your 2FA from Users.
- After 5 wrong passwords the account is locked for 15 minutes (both set in Security settings).
- *My sessions* lists where you are signed in; sign other devices out there.

## Overview

**Dashboard**: today's numbers and anything that needs you: leads to review, paused
campaigns, conversations waiting for staff, failed automation runs.

## Growth

### Leads (*leads:read*)

The lead database. Filter by industry, source, status, score, city and country; search by name,
email or phone. Click a lead to edit it inline or re-categorise it (the change is audited).

- **Bulk actions**: select rows to change status, industry or tags, or export them.
- **Import CSV**: columns name, email, phone, website, city, country, industry. Duplicates are
  merged (newest non-empty value wins) and every import needs a *lawful basis*.
- **Export CSV**: the current filter. Exports are audited and include only what your role sees.
- Lists show up to 10,000 matching leads; narrow the filter or export to see more.

### Review queue (*leads:read*)

Leads the categoriser wasn't sure about (confidence below 0.5). Pick the right industry, or
confirm the suggestion. Decisions don't change the categoriser: to improve future matches, add
keywords under Industries.

### Sources & jobs (*sources:read*)

Where leads come from: the Google Places connector and polite crawler sources. Run a job
("textile companies Karachi"), watch its progress and results. A source marked **blocked** hit a
CAPTCHA or was refused: LeadPilot never works around that. Replace it with a licensed provider.

### Templates (*templates:read*)

Email and WhatsApp templates, per industry. Variables: `{{company_name}}`, `{{industry}}`,
`{{city}}`, `{{sender_name}}`. Every email gets the unsubscribe link and your postal address
added automatically. WhatsApp templates must be approved by Meta before use; their status is
synced from Meta.

### Campaigns (*campaigns:read*)

1. **New campaign**: channel, template, audience (industry, cities, countries, status, minimum
   score), throttle and send window. The preview shows who it reaches and why the rest are
   skipped (opted out, no consent for that country, no address, contacted recently).
2. **Launch**: the recipient list is fixed at launch. Small audiences start at once; large
   ones (over 5,000 companies) show *launching* for a minute or two while the list is built.
   If it can't be built, the campaign returns to draft with the reason and you get a
   notification.
3. **Running**: live stats. **Pause** and **Resume** at any time; **Cancel** stops for good.

A campaign pauses itself when bounces pass 5% or complaints pass 0.1%, and WhatsApp campaigns
pause when Meta lowers the number's quality rating. See
[A campaign paused itself](runbook.md#a-campaign-paused-itself).

### Conversations (*conversations:read*)

One inbox for email and WhatsApp. The CRO agent answers by itself (or drafts, in review mode).
**Take over** to answer yourself; the agent stays out until you hand back. WhatsApp shows the
24-hour window: after it closes only an approved template can be sent.

### Qualified leads (*crm:read*)

Leads the agent handed over, with its score and a summary. Assigned round-robin within the
industry's staff group; reassign, change the stage and add notes. Sales Staff see only theirs.

### Automation (*automation:read*)

Rules: *when* (an event or a schedule), *if* (conditions), *then* (actions). New rules start in
dry-run: they log what they would do. The run log shows every run, and failed ones can be
retried. **Pause automation** in Settings stops every rule at once. Details:
[automation.md](automation.md).

### Analytics (*analytics:read*)

Extraction, delivery, opens, clicks, replies, WhatsApp responses, qualification and the
funnel, by period, channel and industry. Figures refresh within a minute. Details:
[analytics.md](analytics.md).

## Administration

### Users (*users:read*)

Invite users (they get a temporary password), change their role and groups, reset 2FA,
deactivate. Deactivating signs them out everywhere; their history stays.

### Roles & permissions (*roles:read*)

The permission matrix. System roles can be adjusted (except Super Admin, which always has
everything); custom roles can be added.

### Groups (*groups:read*)

Staff groups per industry, used for round-robin assignment of qualified leads.

### Industries (*leads:read*)

Categories and their keywords. Adding keywords improves the rule-based categoriser; leads it
can't place with confidence go to the LLM, then to the review queue.

### CRO agent (*cro:manage*)

The agent's name, service summary, mode (review first or automatic), daily budget, the
playbook weights and handover threshold, and the **knowledge base**. The agent uses only
approved knowledge-base items: replace the placeholders with your real services, FAQs, price
ranges and links before going live. Details: [cro-agent.md](cro-agent.md).

### Sending settings (*campaigns:read*)

Sender identity (name, company, postal address: required in every email), sending domains with
their SPF/DKIM/DMARC check and hourly/daily caps, WhatsApp numbers with their quality rating,
and consent rules per country. New domains start with low caps for warm-up; raise them
gradually as the domain builds a reputation.

### Suppression list (*suppression:read*)

Everyone who must not be contacted: unsubscribes, STOP replies (English and Urdu), bounces,
complaints, erasure requests, and addresses you add. Every channel checks it before sending.

### WhatsApp simulator (*channels:manage*, development only)

Plays the customer's side of a WhatsApp conversation against the mock provider. Not available
in staging or production.

### Data requests (*privacy:manage*)

GDPR requests: **export** gives everything held about a person; **erase** deletes it and adds
them to the suppression list so they are never contacted again. Both are audited.

### Security settings (*security:read*)

Password policy (minimum length, reuse of recent passwords, lockout after failed attempts),
which roles must use 2FA, and retention: how long leads (default 2 years), raw provider
webhooks (90 days) and the audit log (24 months) are kept.

### All sessions (*security:read*)

Every signed-in session; sign any of them out.

### Audit log (*audit:read*)

Every change: who, what, before and after, from where. Filter by user, action and entity.
The log can't be edited or deleted, even by a Super Admin.

## Production notes

- Production starts with **DRY_RUN on**: everything works, but nothing reaches a real inbox
  or phone. Campaign pages show a *DRY RUN* badge. It is switched off only through the
  [go-live checklist](deployment.md#6-go-live).
- The first Super Admin is created from `SEED_ADMIN_EMAIL` at the first deploy; invite
  everyone else from Users.
