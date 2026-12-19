# LeadPilot: Phase 2 (Extraction + lead database) plan

Status: **built.** You chose Option A (Places for discovery only, each company's own website for the data). The demo script is [phase-2-demo.md](phase-2-demo.md); differences from this plan are listed at the end.

## 0. Your answers and how this plan uses them

| Question | Your answer | What the plan does |
|---|---|---|
| Recipient countries | Most countries | Treat every lead to the strictest common standard (GDPR-style): record source, lawful basis and collection date, support export and erasure, enforce retention. Country-specific *sending* rules (for example, Germany and Canada want prior consent for cold B2B email) belong to P3, where sending happens. |
| Data sources | Google Places API, or whatever I choose | Places for **finding** businesses, plus a polite crawler for each company's **own website**. See §1: Google's terms don't allow storing Places data. |
| Volumes | 100 | Read as about 100 leads a month. That is small, so: one extractor worker, no partitioning, cost per month is a few dollars at most. Scaling work stays in P6. |
| CRM | Don't know | Internal CRM only. The connector interface is a P4 item; decide then. |
| LLM provider | Anthropic | The categorisation fallback (Appendix B) calls Claude through the Anthropic SDK. Mock provider in dev and CI. |
| Hosting | New AWS account | No effect on P2. Account setup is part of P6. |

## 1. Decision needed: Google Places and storing lead data

Google's terms for the Places API, as I read them, say:
- **Place IDs** may be stored indefinitely.
- **Latitude and longitude** may be cached for up to 30 days.
- **Everything else** (business name, phone, website, address) may not be copied into your own database. The Places policy page names business names and addresses specifically.
- The Places API doesn't return email addresses at all.

Sources: [Places API policies](https://developers.google.com/maps/documentation/places/web-service/policies), [Maps service terms](https://cloud.google.com/maps-platform/terms/maps-service-terms). This is my reading, not legal advice.

The brief requires honouring each source's terms (rule 1), so a lead database filled directly from Places is out. The options:

**A. Recommended: Places to find businesses, each company's own website as the stored source.**
- A Places text search ("textile companies Karachi") returns candidates. We keep the **place ID** and use the website link only while the job runs.
- The polite crawler then visits that website (robots.txt, rate limits, our own User-Agent). It reads the home, contact and about pages and collects the name, email, phone and address the company publishes itself.
- Only what came from the company's own site is stored, with that page as `source_url`.
- Companies with no website, or whose site blocks crawling, are not stored. Job stats count them so you can see what was skipped.
- Grey area: whether using the website link from Places to reach the site counts as building content from Google data. I think storing what the company publishes about itself is fine, but please confirm with whoever advises you on legal matters.

**B. Licensed B2B data provider** (for example Apollo, Dun & Bradstreet or Kompass).
- Their licence allows storage, and they often include named contacts and emails.
- Costs money and needs an account. The connector interface in §3 is ready for one; I'd add it once you pick a provider.

**C. Store Places data anyway.** Breaks Google's terms. Not offered.

You can also run A now and add B later.

## 2. How data flows

```mermaid
flowchart LR
  UI[Admin: start job] --> API[NestJS API]
  API -->|create job| EX[Extractor service + Celery worker]
  EX -->|text search: place IDs + website links| PL[Google Places API]
  EX -->|robots.txt, rate-limited| WS[Company websites]
  EX -->|normalised listings| API
  API -->|low-confidence category| AG[Agents service: Claude classifier]
  API -->|dedupe, merge, encrypt, audit| DB[(Postgres)]
```

The API stays the **only writer** to the database. PII encryption and audit logging live in its Prisma extension, and Python writing directly would skip both. The extractor posts batches to an internal ingest endpoint.

## 3. Extractor service (`services/extractor`)

- **Connector interface** (exists): `fetch(query, industry, location) -> RawListing[]`. New connectors:
  - `places_discovery`: Places API (New) Text Search with a field mask of `id`, `websiteUri` and `types`. Only the place ID is kept.
  - `website`: a polite crawler. Details below.
  - `provider_api`: a template for option B, not wired to a provider yet.
- **Polite crawler:**
  - Checks `robots.txt` and the site's ToS link before crawling.
  - Sends `LeadPilotBot/0.2 (+contact URL)` as its User-Agent.
  - Allows 1 request every 5 seconds per domain and at most 5 pages per site.
  - Backs off exponentially on 429 or 403 and stops after 3 tries.
  - On a CAPTCHA (known markers, challenge pages) it marks the source `blocked`, stops and raises an admin notification. There is no bypass of any kind.
- **Normalisation:**
  - Phone numbers go to E.164 (`phonenumbers`, using the job's country as default).
  - Emails are lowercased, then checked for syntax and for an MX record (`email-validator` + `dnspython`).
  - Websites are reduced to their registrable domain (`tldextract`).
- **Jobs:**
  - A Celery worker on Redis runs each job.
  - Jobs are resumable: a cursor holds the page token and places done.
  - Jobs are idempotent: a re-run updates leads rather than duplicating them.
  - Jobs are incremental: a website whose content hash hasn't changed is skipped.
  - A cron schedule per source comes from Celery beat.

## 4. Categorisation

1. **Keyword rule first.** Each industry's `keywords[]` is matched against the name, domain, page title, meta description and Places `types`. The match strength gives a confidence from 0 to 1.
2. **Below 0.7: Claude classifier.**
   - The agents service gets `POST /classify`, using the Appendix B prompt with structured JSON output: `{category, confidence, reason}`.
   - It calls `claude-opus-5-5` through the Anthropic Python SDK at low effort. Server-side refusal fallback is on: if the model declines, the API retries on another model in the same call.
   - About 30 calls a month at this volume costs well under US$1.
   - Claude Haiku 5.5 is a cheaper option if you'd rather use it; your call.
3. **Below 0.5: review queue.** The lead gets status `review`, and an admin picks the industry.

We store `industry_confidence`, how the category was set (`rule`, `llm` or `manual`) and a short reason.

## 5. De-duplication and merge (API)

- **Dedupe key:** `dedupe_hash` = SHA-256 of the normalised domain. Without a domain, it hashes normalised name + E.164 phone + city. A unique index enforces it (exists).
- **Merging into an existing lead:** for each field, the most recent non-empty value wins. Values an admin typed by hand are never overwritten by a crawl.
- **Audit:** each merge writes an audit row with the before and after values.

## 6. Schema changes (one migration)

| Table | Change |
|---|---|
| `sources` | add `connector` (`places_discovery`, `website`, `provider`), `config` JSON, `blocked_reason`, `blocked_at` |
| `companies` | add `place_id` (unique, nullable), `category_method`, `category_reason`, `content_hash`, `last_seen_at`, `review_reason`, `edited_fields` (fields an admin changed by hand) |
| `notifications` | new: id, type, title, body, entity, entity_id, read_at, created_at (dashboard bell; "source blocked" is the first use) |
| `security_settings` | add `lead_retention_days` (default 730), applied by a daily job |

## 7. API endpoints (prefix `/api/v1`)

| Area | Endpoints | Permission |
|---|---|---|
| Sources | `GET/POST /sources`, `PATCH /sources/:id`, `POST /sources/:id/unblock` | `sources:read`, `sources:manage` |
| Jobs | `GET/POST /extraction-jobs`, `GET /extraction-jobs/:id`, `POST /extraction-jobs/:id/cancel`, `POST /extraction-jobs/:id/retry` | `sources:*` |
| Leads | `GET /leads` (filters: industry, source, status, country, city, confidence, text search; cursor pagination), `GET/PATCH/DELETE /leads/:id`, `POST /leads/:id/recategorise`, `POST /leads/bulk` (set industry, set status, delete) | `leads:*` |
| Import and export | `POST /leads/import` (CSV, validated row by row, results report), `GET /leads/export` (CSV) | `leads:import`, `leads:export` |
| Review queue | `GET /leads/review`, `POST /leads/:id/review` (approve with industry) | `leads:update` |
| Industries | `GET/POST /industries`, `PATCH /industries/:id` (name, keywords, active) | new `industries:manage` |
| Data-subject requests | `POST /privacy/export`, `POST /privacy/erase` (by email or phone; erasure also adds the contact to the suppression list) | new `privacy:manage` |
| Notifications | `GET /notifications`, `POST /notifications/:id/read` | signed-in user |
| Internal | `POST /internal/ingest` (from the extractor; service token, not reachable through the web proxy) | service token |

Sales Staff keep seeing only their assigned leads. Assignment starts in P4, so until then they see none.

## 8. Admin console

- **Leads:** a table with filters, inline edit, re-categorise, bulk actions, CSV import and export, and a detail drawer showing source, lawful basis and audit history.
- **Review queue:** low-confidence leads, each with the classifier's reason and one-click approval.
- **Sources & jobs:** add or configure a source, start a job, watch its progress and stats, see blocked sources and unblock them.
- **Industries:** add categories and edit their keywords.
- **Notifications** bell in the header.

## 9. Tests

- **Unit, Python:**
  - Phone, email and domain normalisation.
  - robots.txt handling, rate limiting and backoff.
  - CAPTCHA detection.
  - Keyword classifier.
  - Classifier JSON validation.
- **Unit, TypeScript:** dedupe hash, merge rule (including protecting hand-edited fields), CSV import validation.
- **Integration:**
  - Places and website connectors run against **recorded fixtures**, so CI never makes live calls.
  - The classifier runs against the mock LLM, plus one recorded Claude response.
- **API e2e:** ingest, dedupe and merge, the audit row for a merge, review queue, privacy export and erase.
- **Playwright:** start a job with fixture data, leads appear categorised and de-duplicated, then edit one and re-categorise it.

## 10. Acceptance (from the brief)

- **Pipeline check:** a job for "textile companies Karachi" fills categorised, de-duplicated leads.
  - CI checks this with recorded data.
  - I'll do one live run once there are keys (see §11).
- **Admin check:** an admin can edit leads and re-categorise them.

## 11. What I need from you

1. **Decision on §1:** A (recommended), B, or A now and B later.
2. **Google Cloud key** with *Places API (New)* turned on and billing set up, for the live run. It goes in `.env` as `GOOGLE_PLACES_API_KEY`, never in code. Google gives monthly free usage, which likely covers 100 leads.
3. **Anthropic API key** from the Claude Console, in `.env` as `ANTHROPIC_API_KEY` (AWS Secrets Manager in production). The classifier runs inside a container, so it needs a key rather than a browser sign-in.
4. **Your "go".**

## 12. As built: differences from this plan

- Leads imported from CSV get their own source type, `import` (migration `20261219120100_import_source_type`), so the record of where a lead came from stays accurate.
- A company found only on a directory page is de-duplicated by name + phone + city; the directory page URL is its `source_url` but never its domain.
- When a finished job hit CAPTCHAs on company sites, admins get a notification (the plan only alerted for blocked sources).
- `@nestjs/schedule` is pinned to 6.x: version 12 is ESM-only and Jest can't load it.
- Rendering JavaScript-only websites with Playwright is not built: such sites yield few or no contact details and are counted as `noData`. It's listed as a gap in the Phase 2 summary.
