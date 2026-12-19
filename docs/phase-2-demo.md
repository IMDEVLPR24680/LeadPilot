# Phase 2 demo script

About 15 minutes. It runs offline: recorded Google Places results and small fixture websites stand in for the internet, so no API keys are needed.

## 0. Start the stack with the fixture sites

In `.env` set:

```
PLACES_MODE=fixture
EMAIL_MX_CHECK=false
CRAWL_DELAY_SECONDS=0.5
```

Then:

```powershell
docker compose --env-file .env -f infra/docker-compose.yml --profile app --profile fixtures up -d --build --wait
```

This adds `extractor-worker` (Celery) and `fixture-sites` (eight small company and directory websites on `*.test` hostnames) to the Phase 1 stack. The seed creates two sources: **Google Places (discovery)** and **Business directory (template)**, paused.

The fixture Places results are 10 places for "textile companies Karachi". They are built to cover the cases the extractor must handle:

| Place | What happens |
|---|---|
| Alpha Textiles, Indus Weaving, Crescent Yarn | Crawled, categorised **Textile** by keywords |
| Sindh Medical Supplies | Crawled, categorised **Medical**: the query said textile, the website says otherwise |
| Harbour Trading | Crawled; the website is vague, so the keyword score is only 0.58. Below 0.7 the AI classifier is asked as well; the more confident answer wins (with `LLM_PROVIDER=mock` that's the keyword result). It stays out of the review queue, which takes leads below 0.5 |
| A second listing for alpha-textiles.test | Same website: skipped as a duplicate |
| No-robots site | `robots.txt` disallows us: not crawled |
| CAPTCHA wall | A CAPTCHA page: skipped, counted, admins notified. No bypass. |
| Facebook-only business, business without a website | Not crawled: we only store what a company publishes on its own site |

## 1. Run the extraction (acceptance: "textile companies Karachi" fills categorised, de-duplicated leads)

1. Sign in as the super admin (or `ops.admin@leadpilot.local`). Open **Sources & jobs**.
2. On **Google Places (discovery)** click **Run job**. The query is pre-filled: *textile companies*, Karachi, PK. **Start**.
3. Watch the job row: queued → running → succeeded. The stats line reads roughly *10 found · 5 crawled · 1 duplicate · 2 no website · 1 robots.txt · 1 CAPTCHA · 5 new · 1 AI call*.
4. The bell shows a notification: *Some sites showed a CAPTCHA*.
5. Open **Leads**, search `Alpha`. The row shows Textile, a confidence badge, Karachi, PK, and the phone in E.164 format.
6. Click the lead: the dialog shows where it came from: the website URL, source, collected and last-seen dates, lawful basis, the retention date and the Google place ID (the only Places field we keep).

## 2. De-duplication and incremental runs

1. Run the same job again. It finishes quickly: places seen in the last 30 days are skipped (`skipped known`), and nothing new is created.
2. In **Leads** there is still exactly one Alpha Textiles, even though Places listed it twice.
3. Optional: `pnpm --filter @leadpilot/api test:e2e` shows merge rules in action: the newest non-empty value wins, a field edited by hand is never overwritten by a later crawl, and each merge writes a `lead.merge` audit row.

## 3. Review queue and re-categorisation (acceptance: the admin can edit and re-categorise)

1. Leads land in the **Review queue** when confidence is below 0.5 or no industry fits. Import a CSV row without an `industry` column (section 4) to see one there. In live mode with `LLM_PROVIDER=anthropic`, sites that match no keywords go there when the classifier isn't sure either.
2. Open it, choose an **Industry**, **Re-categorise**. It leaves the queue, method *manual*, confidence 100%. Later crawls keep this choice. Harbour Trading (58%, Textile) is a good one to re-categorise from the Leads table, too.
3. Open any lead, change the city, **Save**. The dialog notes *Edited by hand: city*; crawls won't overwrite it.
4. In **Leads**, tick a few rows: bulk **Set industry**, **Set status**, **Delete**.
5. **Security → Audit log** shows each change with before/after values.

## 4. CSV import and export

1. **Leads → Import CSV**. Columns: `name` (required), `website`, `email`, `phone`, `city`, `country`, `industry` (slug). Describe where the rows came from; this is stored as the source. Bad rows are listed with the reason; rows matching existing leads are merged.
2. **Export CSV** downloads the current filter. The export is audited.

## 5. Industries

1. **Industries** (Administration) lists each category's keywords and lead count.
2. **New industry**, for example *Food & Beverage* with keywords `food, beverage, bakery, restaurant`. New jobs use it straight away, for both the keyword rule and the AI classifier.

## 6. Blocked sources

1. **Business directory (template)**: **Edit** shows the directory config (start URL, CSS selectors for each listing). With the fixture stack, set its start URL to the CAPTCHA fixture `http://captcha-wall.test:8080/` and **Run job**.
2. The job fails, the source shows **Blocked** with the reason, and admins are notified. **Run job** is disabled.
3. **Unblock** puts it back as *paused*. In real use the admin would switch to a licensed data-provider instead.

## 7. Data-subject requests and retention

1. **Data requests** (Administration). Enter an email from one of the leads, **Export their data**: a JSON file with every record that holds it.
2. **Erase their data**, confirm. The email is cleared from company records, matching contacts are deleted, and the address joins the suppression list so no channel will ever contact it.
3. **Security settings → Lead retention** sets how long unworked leads are kept (default 730 days). A daily job at 03:00 deletes leads not seen for longer than that.

## 8. Roles

- Sign in as `campaigns@leadpilot.local`: Leads, import, export and edit work; Sources is read-only.
- Sign in as `sales.textile@leadpilot.local`: Leads is empty (Sales Staff see only leads assigned to them; assignment arrives with CRM handover in Phase 4). Data requests is forbidden.

## Live mode

For real data set `PLACES_MODE=live`, `GOOGLE_PLACES_API_KEY`, `LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, `CRAWLER_CONTACT_URL` (a page that explains the bot), `EMAIL_MX_CHECK=true` and leave `CRAWL_DELAY_SECONDS=5`. Restart `extractor`, `extractor-worker` and `agents`.
