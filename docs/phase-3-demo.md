# Phase 3 demo script

About 20 minutes. Everything stays local: `DRY_RUN=true`, email goes to Mailpit (http://localhost:8025), WhatsApp goes to a mock that you play from the **WhatsApp simulator** page. No AWS or Meta account is needed.

Acceptance (from the brief): a test campaign sends on both channels, tracking events show up, and an opt-out suppresses the contact on all channels.

## 0. Start

```powershell
docker compose --env-file .env -f infra/docker-compose.yml --profile app up -d --build --wait
```

New in this phase: `api-worker` (sends queued messages, runs the 15-second dispatcher, retries failed webhook events, checks WhatsApp quality daily). The API itself runs with `RUN_WORKERS=false`.

Sign in as the super admin (2FA) for steps 1 and 6; the campaign manager (`campaigns@leadpilot.local`) can do the rest.

## 1. Sending settings

**Sending settings** shows the placeholder identity (badge *placeholder*), the seeded domain `mail.leadpilot.test` (not verified), the mock WhatsApp number, the country consent rules and the opt-out words. With `DRY_RUN=true` these placeholders only warn; with it off, a campaign can't launch until the identity is set and the domain passes SPF, DKIM and DMARC (**Check DNS** shows what to add).

## 2. Email template

**Templates → New template**, channel Email, industry Textile:
- Subject: `{{industry}} idea for {{company_name}}`
- Body: `Hi {{first_name_or_team}},` … `{{one_line_personalisation}}` … `We help {{industry}} businesses in {{city}}.` … `Prefer WhatsApp? {{whatsapp_link}}`

Try `{{company}}`: refused, unknown variable. **Preview** fills it from a real Textile lead and shows the footer every email gets: company, postal address and unsubscribe link.

## 3. Email campaign (acceptance: test campaign sends; tracking shows)

**Campaigns → New campaign**: the template, industry Textile, city Karachi. **Check audience** shows who gets it and who is skipped (opted out, no consent for their country, no address). Save the draft, then **Launch**.

Within about 15 seconds the worker sends it. On the campaign page the *Sent* count rises. In Mailpit open one email:
- the `List-Unsubscribe` and `List-Unsubscribe-Post` headers (Headers tab);
- links rewritten through `/api/v1/public/t/c/…` (signed: change the target and you get a 404);
- the footer with the unsubscribe link.

Click the link in Mailpit (opens the real target), and view the HTML (loads the open pixel): *Clicked* and *Opened* rise on the campaign page.

To try events Mailpit can't produce, use the simulate menu on each recipient row (dev only): delivery, bounce, complaint, reply. Two bounces in a small campaign trip the **auto-pause** (bounce rate over 5%, judged after 20 sends; complaints over 0.1%); **Resume** is refused while the rate is still over.

## 4. Reply → inbox

Simulate a **reply** on a recipient. **Conversations** shows the thread; reply from the inbox and the email lands in Mailpit with "Re:".

## 5. WhatsApp (opt-in only)

1. **WhatsApp simulator** (needs `channels:manage`): "a customer messages you" from `+923001234567`. A new inbound lead appears in the review queue; the conversation shows a 24-hour countdown; the contact is opted in to WhatsApp.
2. Reply with free text from the inbox: it appears in the simulator's outbox.
3. **Templates → New template**, channel WhatsApp, Meta name `lp_intro`, category Marketing. **Submit**: the mock approves at once.
4. A WhatsApp campaign to that lead's city reaches only opted-in contacts; everyone else is counted as *no opt-in*.
5. Copy a message ID from the outbox and send a *read* status: the campaign's *Read* count rises.

## 6. Opt-out on every channel (acceptance)

- In the simulator, send `بند کریں` (or `STOP`) from the same number. The contact gets one confirmation in Urdu and is suppressed for email and WhatsApp, on every address they have. The inbox refuses further replies.
- Or open an email's unsubscribe link: the public page shows a masked address and an **Unsubscribe** button; no sign-in. Mail clients' one-click unsubscribe hits the same endpoint.
- **Suppression list**: search the exact address or phone number. Erasure (data-request) entries can't be removed.
- **Quality**: in the simulator set the number to RED. It's flagged, its running WhatsApp campaigns pause, admins get a notification.

## Tests that cover this

- API e2e: `apps/api/test/messaging.e2e-spec.ts` (campaign, throttling, tracking, auto-pause, unsubscribe, WhatsApp window and opt-out, webhook signatures).
- Playwright: `apps/web/e2e/messaging.spec.ts` (template → campaign → Mailpit → unsubscribe page → suppression list).
