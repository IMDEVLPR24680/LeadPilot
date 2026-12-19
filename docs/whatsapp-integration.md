# WhatsApp integration design

Phase 3. Provider: Meta WhatsApp Cloud API (default); a mock provider is used in dev and tests. Twilio and 360dialog fit the same interface but aren't built.

## Policy: opt-in only (decision "Option A", 2026-12-19)

Meta only lets a business message people who gave it their number **and** opted in to WhatsApp messages from it. A phone number on a company website is not an opt-in, so LeadPilot never sends cold WhatsApp messages. Email is the cold channel.

A contact counts as opted in to WhatsApp when:

| How | Recorded as |
|---|---|
| They message our number first | `waOptInStatus=opted_in`, source "Messaged us on WhatsApp" |
| They tick "Yes, message me on WhatsApp" on the email preferences page | source "Preferences page" |
| Staff record an opt-in on the contact, with its source (required) | the source text staff typed |

A contact who opted out (any channel, any way) is never opted in again automatically; staff can't opt in a suppressed contact either (`409 CONTACT_SUPPRESSED`).

WhatsApp campaigns include only opted-in contacts. Everyone else is skipped and counted.

## Adapter interface

`apps/api/src/messaging/providers/whatsapp.provider.ts`

| Method | Use |
|---|---|
| `sendTemplate(to, template, params)` | First contact, and any message outside the 24-hour window. The template must be `approved`. |
| `sendText(to, text)` | Free text, only while the 24-hour window is open. Checked when queued **and** again just before sending. |
| `handleWebhook(body)` | Parses inbound messages, delivery statuses, template status changes and quality changes. |
| `syncTemplates()` | Pulls template statuses from Meta (also triggered by the *Sync WhatsApp* button). |
| `submitTemplate(template)` | Sends a template for Meta review. LeadPilot variables become `{{1}}`, `{{2}}`… in a fixed order, with examples. |
| `qualityRating(numberId)` | Polled once a day per number, as a backstop for missed webhooks. |

`DRY_RUN=true` or `WHATSAPP_PROVIDER=mock` sends nothing to Meta; messages go to an in-memory outbox shown on the **WhatsApp simulator** page.

## Templates

- Written in LeadPilot with the same variables as email (`{{company_name}}`, `{{industry}}`, `{{city}}`, `{{sender_company}}`…). No AI personalisation line: Meta approves fixed text.
- A variable can't be the very first or last thing in the body (a Meta rule).
- Status: draft → submitted → approved / rejected / paused / disabled, updated by webhook (`message_template_status_update`) or sync. Changing the body or category of a submitted template resets it to draft; its Meta name and language are fixed once submitted.

## The 24-hour window

```mermaid
sequenceDiagram
  participant C as Contact
  participant M as Meta
  participant A as LeadPilot API
  participant S as Staff (inbox)
  A->>M: template (opted-in contact only)
  M->>C: template message
  C->>M: reply
  M->>A: webhook: message (signed)
  A->>A: store message, window = reply time + 24h, opt-in
  S->>A: free-text reply (window open)
  A->>M: text
  Note over A: after 24h without a reply, only templates
```

- `conversations.wa_window_expires_at` = time of the contact's last inbound message + 24h.
- The inbox shows a countdown. When the window is closed, the reply box becomes a template picker (opted-in contacts only).

## Webhooks

`GET /api/v1/webhooks/whatsapp`: Meta's subscribe handshake; `hub.verify_token` is compared in constant time with `META_VERIFY_TOKEN`.

`POST /api/v1/webhooks/whatsapp`:
1. The `X-Hub-Signature-256` HMAC-SHA256 over the raw body is checked with `META_APP_SECRET` before anything is parsed. Unsigned or wrongly signed → 403.
2. Each event is stored once in `provider_events` (payload encrypted), keyed by provider + event id, so Meta's retries are harmless.
3. Events are applied; one that fails is retried by the worker (up to 5 times, then admins are notified).

| Event | Effect |
|---|---|
| Inbound message | Conversation found or created (an unknown number creates an *inbound* lead in the review queue with lawful basis *consent*); window opened; contact opted in; campaign recipient marked replied |
| Opt-out word (STOP, unsubscribe, بند کریں, band karo… editable in Sending settings) | Contact suppressed on **every** channel (all their addresses), conversation closed as opted out, one confirmation sent in English or Urdu |
| Status sent / delivered / read / failed | Recipient and message updated; statuses never go backwards. Error 131026 is shown as "Not reachable on WhatsApp" |
| Template status | Local template updated; template managers notified on rejection |
| Quality / phone number update | On a drop (GREEN → YELLOW → RED, or a messaging-limit downgrade) the number is flagged, its running campaigns are paused, and channel admins are notified. Recovery to GREEN un-flags it; campaigns stay paused until someone resumes them. |

## Throttling

Per number: hourly and daily caps (Sending settings), counted across all campaigns. Per campaign: per-minute and per-day limits, and an optional send window in the campaign's time zone. Meta's own messaging tier (250 / 1K / 10K… unique contacts a day) is higher than our defaults; keep the daily cap under it.

## Going live checklist

1. Meta Business verification; WhatsApp Business Account; a phone number added in Business Manager.
2. A system-user access token with `whatsapp_business_messaging` and `whatsapp_business_management` → `META_ACCESS_TOKEN` (Secrets Manager in production), `META_WABA_ID`.
3. App secret → `META_APP_SECRET`; pick a random `META_VERIFY_TOKEN`. The API refuses to start in production with the `dev-` defaults.
4. Webhook URL `https://<public host>/api/v1/webhooks/whatsapp`, subscribed to `messages`, `message_template_status_update`, `phone_number_quality_update`.
5. Add the number in **Sending settings** with its Meta phone number ID.
6. Write templates, submit, wait for approval.
7. Set `WHATSAPP_PROVIDER=meta` and `DRY_RUN=false`.
