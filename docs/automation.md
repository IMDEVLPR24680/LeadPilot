# Automation engine (Phase 5)

Rules that react to what happens to a lead, or run on a schedule, and then act: send a template, assign, tag, pause a campaign, notify, hand a conversation to the CRO agent or to staff. Brief §6.5.

## How a rule runs

```mermaid
flowchart LR
  W[API writes: leads, tracking, replies, handover] -->|ids only| O[(automation_events: outbox)]
  O -->|every 5 s| F[engine feeders]
  S[no-reply sweep, every 15 min] --> F
  T[cron tick, every minute, business time zone] --> F
  F -->|conditions hold? one run per rule + key| R[(automation_runs)]
  R --> Q[(BullMQ automation queue)]
  Q --> X[api-worker: execute]
  X -->|conditions again, then actions in order| A[actions]
  A -->|send_template| SQ[Phase 3 send queue: suppression, consent, 24 h window, DRY_RUN]
  A --> AU[audit_logs: one row per action]
  X -->|5 failed tries| D[dead letter: run status dead + notification]
```

1. **Events go into an outbox.** Code that changes something writes a row to `automation_events` (type plus ids, never PII):
   - `lead.created` and `lead.categorised` come from the Prisma extension, so every path that creates or recategorises a company emits them (extraction, CSV import, inbound WhatsApp, manual edits).
   - `email.opened` (first open only), `email.clicked`, `email.replied` and `wa.replied` come from the tracking and webhook handlers. Opt-out replies don't count as replies.
   - `lead.qualified` comes from the CRO handover.

   The outbox row is written right after the change, not in the same database transaction. If the API died between the two, that one event would be lost. "No reply" and time rules don't depend on events, so they aren't affected.
2. **Feeders turn events into runs.** For each active rule whose trigger matches, the engine checks the conditions against fresh data. If they hold, it creates one `automation_runs` row. The row is unique on (rule, dedupe key), so nothing fires twice:

   | Trigger | Dedupe key | Fires |
   |---|---|---|
   | Event rules | the event id | once per event |
   | No reply for X days | conversation id + time of our last message | once per message we sent that got no reply; a new message from us starts a new wait |
   | Schedule (cron) | tick time + company id | once per lead per tick; a tick continues over later minutes until every matching lead is reached |

   Leads that don't match the conditions get no run, so the log only shows rules that acted or tried to act.
3. **The worker executes runs.** It checks the kill switch, the rule (still on?) and the conditions again, then does the actions in order and records what each did (done, skipped plus reason, or dry run).
   - An error retries the run with exponential backoff (30 s, 1, 2, 4 min). After 5 tries the run is a **dead letter**: status *Failed* in the run log, plus a notification to everyone with *automation:manage*. Staff can **Retry** or **Dismiss** it.
   - A retry doesn't repeat actions that already succeeded.
   - Each action writes an audit row (`automation.<action>`, entity `automation_run`).

## Triggers

| Trigger | Settings | Notes |
|---|---|---|
| A lead is added | none | |
| A lead gets an industry | none | when the industry is set or changes |
| An email is opened / a link is clicked | none | the open pixel is unreliable (Apple Mail Privacy Protection, image blocking); prefer clicks and replies |
| Someone replies by email / on WhatsApp | none | not for STOP / unsubscribe replies |
| The CRO agent hands a lead over | none | |
| No reply for some days | days (1–90); channel of our last message (email, WhatsApp or either) | checked every 15 minutes. It only looks back 7 days past X, so switching a rule on doesn't message months-old leads |
| On a schedule | 5-field cron in the business time zone | ticks from before the rule was switched on (or its schedule changed) are not replayed |

## Conditions

Fields: industry, country, city, lead status, tags, source, conversation channel, campaign, conversation status, qualification score, CRM stage, WhatsApp opt-in, has email, has phone, unanswered follow-ups, days since the lead was added.

Operators: is, is not, is one of, is none of, at least, at most, contains, is set, is not set. Text is compared case-insensitively. Conditions combine with *all* or *any* (one level).

## Actions

| Action | What it does | Skips when |
|---|---|---|
| Send a template | Queues an approved template to the lead's contact through the Phase 3 send path. Email templates are rendered with the lead's fields. Counts as a follow-up on that conversation | see "Limits" |
| Assign | The open qualified lead (and the conversation) to a user, or in turn within a group (same round-robin cursor as handover) | no open lead or conversation; no active user |
| Tag the lead | Adds or removes tags (`companies.tags`, filterable) | tags already as wanted |
| Pause a campaign | The campaign the lead came from, or a named one | not running |
| Notify | Bell notification to a user (optionally by email too) or to everyone with a permission | user not active |
| Hand the conversation to | the CRO agent, or staff | suppressed contact (to the agent); already there |

## Limits (decisions 1.1 and 1.2)

Every automated message checks, in this order:

1. The contact is not on the suppression list and has the right address.
2. Consent:
   - WhatsApp always needs a WhatsApp opt-in. Without one the action is **skipped and logged as "No WhatsApp opt-in"**, never sent.
   - Email follows the country consent rules from Phase 3.
3. The template is active and for the channel. WhatsApp templates must be approved by Meta.
4. **At most one automated message per contact per 24 hours**, across all rules.
5. **No more after 3 unanswered follow-ups** on that conversation. A reply resets the count.
6. **Send hours.** The message waits (the run is re-queued, not failed) until the campaign's send window opens. Leads without a campaign wait for 9:00–18:00 on working days in the contact's country; Friday–Saturday weekends are respected.
7. **Caps.** Domain and number hourly and daily caps are shared with campaigns; the message waits if they are reached.
8. The send worker then checks suppression, the WhatsApp 24-hour window and `DRY_RUN` again before anything leaves.

## Safety

- **New rules start switched off** (decision 1.3). Campaign managers and admins manage rules (*automation:manage*); everyone with *automation:read* sees them and the run log.
- **Dry run** per rule: actions are logged as "Would …" and nothing changes or is sent.
- **Preview** in the builder: how many leads or conversations match right now, with examples. Changes nothing.
- **Kill switch** (Automation → Settings): pauses every rule. Events that arrive while paused are dropped, not replayed later; queued runs are skipped with "Automation is paused".
- **Loop guard**: an event caused by automation can trigger more rules only 3 steps deep. Today no action emits events that rules listen to, so loops can't start; the guard is there for later actions.
- Rules are validated when saved: referenced templates, users, groups and campaigns must exist, and a template must match its channel.

## Admin guide

**Make the brief's rule.** Automation → **New rule**:
- Trigger *No reply for some days*, 3 days, after our message on *Email*.
- Action *Send a template*, WhatsApp, *WhatsApp follow-up*.
- Leave **Dry run** on, **Preview**, **Save**, then **Switch on**.
- After a day, check the **Run log**. When the runs look right, edit the rule and switch dry run off.

**Check now** runs the feeders immediately instead of waiting for their timers (useful for demos). Runs are executed by the worker within seconds.

**Run log statuses**: *Queued* (waiting, maybe for send hours: the details say why), *Done*, *Skipped* (with the reason), *Dry run*, *Retrying*, *Failed* (dead letter), *Dismissed*.

**Business time zone** (Automation → Settings, default Asia/Karachi) is used for schedules and for the analytics days.

## API

| Method | Path | Permission |
|---|---|---|
| GET | `/automation/rules`, `/automation/rules/:id` | automation:read |
| POST | `/automation/rules` | automation:manage |
| PATCH | `/automation/rules/:id` | automation:manage |
| PUT | `/automation/rules/:id/active` | automation:manage |
| DELETE | `/automation/rules/:id` | automation:manage |
| POST | `/automation/preview` | automation:read |
| GET | `/automation/runs?ruleId&status&companyId&page` | automation:read |
| POST | `/automation/runs/:id/retry`, `/automation/runs/:id/dismiss` | automation:manage |
| POST | `/automation/process` | automation:manage |
| GET / PUT | `/automation/settings` | automation:read / automation:manage |

## Known limits

- The outbox write is not in the same transaction as the change (see above).
- A time rule works through its leads in pages, for up to 45 s a minute, and continues where it stopped (P6). Load test: 93,424 leads in 172 s. A tick that arrives while the previous one is still running is skipped, not queued.
- Runs are created a page at a time (conditions checked 16 at a time, one insert, one queue call). The no-reply sweep made 89,952 runs in 27 s over 107k conversations ([results](load-test-results.md)).
- Conditions are one level (all / any), no nested groups.
- Email open tracking is unreliable by nature; rules on opens will fire for some people who never read the email.
