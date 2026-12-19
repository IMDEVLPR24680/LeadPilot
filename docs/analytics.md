# Analytics (Phase 5)

The **Analytics** page (needs *analytics:read*: Super Admin, Admin, Campaign Manager, Viewer) and the KPI tiles on the dashboard. Brief §6.6.

## What is counted

All numbers are for the chosen date range, with days in the **business time zone** (Automation → Settings, default Asia/Karachi). Filters: industry and channel.

| Panel | Measures | Counted from |
|---|---|---|
| KPIs | new leads, email reply rate, WhatsApp response rate, qualification rate | below |
| Extraction | jobs, success rate (succeeded ÷ finished), found / new / updated, review queue, blocked sources | `extraction_jobs` started in the range |
| Email | sent; delivered, bounced, complaints, unsubscribed (of sent); opened, clicked, replied (of emails that didn't bounce, since not every provider reports delivery). Bounce above 5 % and complaints above 0.1 % are flagged (brief §4.4) | `campaign_recipients` sent in the range |
| WhatsApp | sent; delivered, replied, failed (of sent); read (of delivered); STOP opt-outs; the number's quality rating | `campaign_recipients`, `suppression_list` |
| CRO agent | new conversations, AI replies, escalations and reasons, handovers, qualification rate (handovers ÷ conversations with a reply in the range), average score, model cost | `conversations`, `messages`, `qualifications`, `crm_leads` |
| Funnel | new leads → contacted → replied → qualified → won | distinct leads with that step **in the range** |
| Day by day | new leads, emails sent / opened / replied, WhatsApp sent / replied, qualified | one chart per measure, each on its own scale, with a table view |
| Campaigns | top 10 by messages sent | |
| Automation | runs by status, top skip reasons, link to failed runs | `automation_runs` |

The funnel counts activity in the range, not a cohort: a lead contacted this week that was found last month counts as *contacted* but not as *new*. Rates show the count and the denominator next to the percentage, and "—" when there is nothing to divide by.

## Live and cached

- Totals are counted **live** from the source tables on every request. The page refreshes every minute.
- The daily series reads closed days from `metrics_daily`, which is filled the first time a day is asked for. Today is always live.
- An hourly roll-up on the worker recounts the last 3 days, because late webhooks can still change them, and fills the last 90.
- **Recount** drops the cached days in the range so they are counted again.
- Campaign and channel filters are always computed live, not cached.

This deviates from the plan, which had a nightly-only roll-up. The live totals mean the dashboards are never a day behind.

## Who sees what

- Sales staff don't have *analytics:read*. They see their own qualified leads on the Qualified leads page.
- Numbers are aggregates only: no names, emails or phone numbers are shown on the page.

## API

| Method | Path | Notes |
|---|---|---|
| GET | `/analytics/overview?from&to&industryId&channel&campaignId` | dates `YYYY-MM-DD`, at most 366 days |
| GET | `/analytics/series?from&to&industryId&channel&campaignId` | one value per day per measure |
| POST | `/analytics/rebuild` `{from, to}` | drops cached days |

## Known limits

- Live totals run several counts per request. They are fine at the current volume; at Phase 6 scale (1M leads), totals will move to roll-ups and indexes will be tuned.
- Escalation reasons are the conversation's current reason, grouped by their first words.
- Charts are plain SVG (no chart library), single-hue, with hover values and a table view.
