# LeadPilot: Phase 5 (Automation + Analytics) plan

Status: **built.** Decisions: §1 recommendations taken (skip and log contacts without a WhatsApp opt-in; 1 automated message per contact per 24 h; campaign managers manage rules, new rules start off; business time zone Asia/Karachi). See [automation.md](automation.md), [analytics.md](analytics.md) and [phase-5-demo.md](phase-5-demo.md).

Differences from this plan, as built:
- Analytics totals are counted live from the source tables; `metrics_daily` caches closed days for the daily series (filled on demand, recounted hourly for the last 3 days) instead of a nightly-only roll-up.
- Charts are plain SVG instead of Recharts (one fewer dependency; single-hue charts with hover values and a table view).
- Conditions are checked before a run is created as well as when it runs, so the log only shows rules that acted or tried to.
- Sales staff don't have *analytics:read* (as in Phase 1), so there is no per-rep analytics view; they see their own leads on Qualified leads.
- The campaign-manager grant ships as a migration, because the seed only adds permissions that are new in a release to existing roles.

Done when (from the brief): the rule "no reply in 3 days → WhatsApp follow-up" fires correctly, and the dashboards show live metrics.

What earlier phases give us: campaigns with throttles, caps and send windows; one send path that re-checks suppression, consent, the WhatsApp 24-hour window and `DRY_RUN`; tracking events (delivered, opened, clicked, replied, bounced, unsubscribed); conversations with the CRO agent and handover; qualified leads with stages; an empty `automation_rules` table and placeholder **Automation** and **Analytics** pages. Phase 5 adds the engine that reacts to events and time, and the numbers.

## 1. Decisions I need from you

### 1.1 Follow-ups to contacts without a WhatsApp opt-in

In Phase 3 you chose WhatsApp to opted-in contacts only (Option A). Most cold-email recipients haven't opted in, so a "no reply in 3 days → WhatsApp follow-up" rule can't reach them.

- **A (recommended): skip them.** The run log shows "skipped: no WhatsApp opt-in". Optionally add a second action to the same rule: an email follow-up for those contacts.
- B: send an email follow-up instead, automatically, whenever the WhatsApp one isn't allowed.

Either way, WhatsApp is never sent without opt-in.

### 1.2 Limits on automated messages

- **Recommended:** at most **3 unanswered follow-ups** per conversation (the brief's rule, already enforced for the agent), at most **1 automated message per contact per 24 hours** across all rules, only inside the campaign's send window (or the country's business hours if there's no campaign), and the existing domain and number caps.
- Or name your own numbers.

### 1.3 Who can create rules that send messages

Today only Super Admin and Admin have `automation:manage`.

- **Recommended:** also give it to **Campaign Managers**. Rules only send through the normal send path, with every check, and new rules start **inactive** until someone switches them on.
- Or keep it to admins.

### 1.4 Dashboard time zone

Days and weeks in the dashboards need a time zone.

- **Recommended:** one business time zone setting, default **Asia/Karachi**, shown on every chart.
- Or UTC.

## 2. How a rule runs

```mermaid
flowchart LR
  SRC[leads, extraction, tracking, inbox, CRO, CRM] -->|emit| EV[(automation_events)]
  CRON[time triggers: cron + no-response sweep every 15 min] -->|emit| EV
  EV --> ENG[engine: match rules, check conditions]
  ENG -->|one run per rule × entity| Q[(BullMQ automation)]
  Q --> ACT[actions: send template, assign, tag, pause, notify]
  ACT -->|messages| SEND[Phase 3 send path: suppression, consent, window, caps, DRY_RUN]
  ACT --> RUNS[(automation_runs: log + dead letters)]
  ACT --> AUD[audit log]
```

1. **Events.** Code that changes something emits an event into an outbox table (`automation_events`) in the same database transaction, so an event is never lost or emitted for a change that rolled back. The worker reads new events every few seconds.
2. **Matching.** For each active rule whose trigger matches, the conditions are checked against the lead, contact, conversation and campaign. A match creates one **run**. The same rule never runs twice for the same event (unique key: rule + event).
3. **Actions** run in order as BullMQ jobs: 5 tries with exponential backoff (30 s → about 8 min). After the last try the run becomes a **dead letter**: it shows in the console with its error, an admin is notified, and it can be retried or dismissed.
4. **Every action writes to the audit log** (actor `system`, with the rule and run id).

### 2.1 Triggers

| Trigger | Fires when | From |
|---|---|---|
| `lead.created` | A lead is added (extraction, import, inbound message, manual) | leads, extraction, events |
| `lead.categorised` | A lead gets or changes its industry | extraction, leads |
| `email.opened` / `email.clicked` | First open / each click of a campaign email | tracking |
| `email.replied` / `wa.replied` | An inbound reply (not an opt-out) | events |
| `lead.qualified` | The CRO agent hands a lead over | handover |
| `lead.no_response_Xd` | X days (set per rule) after our last message with no reply since | sweep every 15 min |
| `time` (cron) | A 5-field cron in the business time zone, e.g. "weekdays 10:00" | scheduler |

`lead.no_response_Xd` fires once per conversation and per message we sent: a second follow-up needs a new message from us and another X days of silence. A cron rule runs its actions for every entity that matches its conditions at that time.

### 2.2 Conditions

A small fixed set of fields and operators, checked with zod. No free-form code or expressions.

- Fields: industry, country, city, lead status, tags, source, channel, campaign, conversation status, score, CRM stage, WhatsApp opt-in, has email / has phone, unanswered follow-ups, days since created.
- Operators: is / is not / in / not in / ≥ / ≤ / contains / is set / is not set.
- Groups: all of (AND) / any of (OR), one level deep.

### 2.3 Actions

| Action | Does | Respects |
|---|---|---|
| Send template | Email or WhatsApp template to the contact | Suppression, consent and opt-in, WhatsApp template-only outside the 24 h window, send window, caps, the limits in §1.2, `DRY_RUN`; counts as a follow-up |
| Assign | The qualified lead or conversation to a user, or round-robin in a group | `crm:read` for the assignee |
| Tag | Add or remove a tag on the lead | |
| Pause | Pause a campaign | |
| Notify | Bell and/or email to a user, a group or a permission | |
| Hand to the CRO agent / take away | Set who handles the conversation | Not for opted-out contacts |

A follow-up goes into the same conversation, so the CRO agent answers any reply as usual, and a reply resets the follow-up count.

### 2.4 Safety

- **Loops:** an action's own effects can trigger rules (e.g. tag → rule on tag), but only 3 levels deep; deeper runs are skipped and logged.
- **Test before switching on:** "Preview" shows how many leads match now and 10 examples; "Dry run" goes through the whole rule and logs what it would do, but sends nothing.
- **Kill switch:** one setting pauses every rule.
- Suppression always wins: a suppressed contact is skipped at match time and again at send time.

## 3. Console

### 3.1 Automation page (`automation:read`; editing needs `automation:manage`)

- **Rule list:** name, trigger, active switch, runs in the last 7 days, last error.
- **Rule builder:** trigger → conditions → actions, with a plain-English summary ("When a lead hasn't replied for 3 days on email, and they have a WhatsApp opt-in, send the WhatsApp template *Follow-up 1*").
- **Run log:** filter by rule, status (done, skipped and why, failed, dead) and lead; retry or dismiss dead letters.
- **Templates for rules:** 3 inactive example rules, including the acceptance rule.

### 3.2 Analytics page (`analytics:read`)

Filters: date range (default last 30 days), industry, channel, campaign. Sales staff see only their own leads' numbers.

| Panel | Metric |
|---|---|
| Extraction | Jobs, success rate, leads found / new / merged, % sent to the review queue, blocked sources |
| Email | Sent, delivered, opened*, clicked, replied, bounced, complained, unsubscribed, as counts and rates per campaign |
| WhatsApp | Sent, delivered, read, replied (response rate), failed, opted out; quality rating |
| CRO agent | Conversations, AI replies, escalations by reason, handovers, qualification rate, average score, AI cost |
| Funnel | Leads → contacted → replied → qualified → won, with conversion between steps |
| Automation | Runs, skipped (by reason), failed, dead letters |

\* Open rates are inflated by mail clients that pre-load images (Apple Mail); the page says so.

- **"Live":** today's numbers come straight from the tables and refresh every 30 seconds. Past days come from a daily roll-up table (`metrics_daily`), filled nightly and on demand, so the page stays fast as data grows toward the brief's 1M leads.
- Charts use Recharts (what shadcn/ui charts are built on), the only new web dependency.
- The **Dashboard** home page gets KPI tiles from the same numbers (this week vs last week).

## 4. Data model changes

- `automation_rules`: add `description`, `created_by_id`, `last_run_at`, `dry_run Boolean`; `trigger_config` now holds the event name, days (for no-response) or cron.
- New `automation_events` (outbox): `id`, `type`, `entity`, `entity_id`, `payload` (ids only, no PII), `depth`, `created_at`, `processed_at`.
- New `automation_runs`: `rule_id`, `event_id`, `entity`, `entity_id`, `status` (queued, done, skipped, failed, dead, dry_run), `skip_reason`, `attempts`, `error`, `actions_log Json`, timestamps; unique `(rule_id, event_id)`.
- `conversations`: add `last_outbound_at` (for no-response).
- `companies`: add `tags String[]` with a GIN index.
- New `metrics_daily`: `day`, `metric`, `industry_id`, `channel`, `campaign_id`, `value`; unique on all keys.
- New `app_settings` row: business time zone, automation kill switch.

## 5. API endpoints (prefix `/api/v1`)

| Method | Path | Permission |
|---|---|---|
| GET/POST | `/automation/rules` | read / manage |
| GET/PATCH/DELETE | `/automation/rules/:id` | read / manage |
| POST | `/automation/rules/:id/preview` | manage |
| POST | `/automation/rules/:id/activate`, `/deactivate` | manage |
| GET | `/automation/runs` | read |
| POST | `/automation/runs/:id/retry`, `/dismiss` | manage |
| GET/PUT | `/automation/settings` (kill switch, time zone) | read / manage |
| GET | `/analytics/overview`, `/extraction`, `/email`, `/whatsapp`, `/cro`, `/funnel`, `/automation` | analytics:read |
| POST | `/analytics/rebuild` (recompute a date range) | analytics:read + admin |

## 6. Tests

- **Units:** condition evaluator, no-response detection (including the 3-follow-up cap, reply resets, one fire per message), loop depth, per-contact 24 h limit, send-window check, cron in a time zone, metric maths.
- **API e2e:** the acceptance rule with a controllable clock. An email campaign goes out, 3 days pass with no reply, the sweep fires, and a WhatsApp follow-up is queued for the opted-in contact; the other contact is skipped for "no opt-in"; a reply stops further follow-ups; a suppressed contact is skipped. Also: a dead letter after 5 failures, then retry. Every action is in the audit log.
- **Playwright:** build the acceptance rule in the builder, preview it, switch it on, trigger it (the test API moves message times back 3 days), see the follow-up in the inbox and the run in the log; Analytics shows the campaign's sends and the funnel moving.
- Analytics numbers checked against a fixed seeded data set.

## 7. Docs

`automation.md` (rules, triggers, conditions, actions, safety, troubleshooting), `analytics.md` (every metric's exact definition), `phase-5-demo.md`; updates to architecture, runbook (dead letters, kill switch, rebuilding metrics), security, README.

## 8. Cost

No new services. Each WhatsApp follow-up is a paid template message (marketing rate for the country; see [cost-model.md](cost-model.md)). Email follow-ups cost SES's per-message rate. The engine and the roll-ups run in the existing `api-worker`.

## 9. Not in this phase

Prometheus, Grafana and Sentry for system health, load tests and partitioning are P6. A/B testing templates and visual drag-and-drop flows aren't in the brief.

## 10. What I need from you

1. Contacts without a WhatsApp opt-in: **skip** (A) or email instead (B) (§1.1).
2. Limits: **recommended** or your numbers (§1.2).
3. Campaign Managers can manage rules: **yes** or no (§1.3).
4. Time zone: **Asia/Karachi** or UTC (§1.4).
5. Your "go".
