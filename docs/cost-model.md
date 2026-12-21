# Third-party cost model

Spreadsheet-ready: copy each table into a sheet. Prices are USD, checked December 2026 from the sources listed at the end. **Check them against each provider's own price page before budgeting**: WhatsApp rates change every quarter, and several figures here come from third-party summaries of Meta's rate card.

Volume assumption (from the Phase 2 answers): about **100 new leads a month**. The last table scales it.

## WhatsApp (Meta Cloud API, per delivered template message)

LeadPilot only sends templates to opted-in contacts; free-text replies inside the 24-hour window are service messages.

| Country | Marketing | Utility | Service reply in window | Note |
|---|---|---|---|---|
| India | 0.0118 | 0.0014 | 0 | |
| UAE | 0.0576 | verify | 0 | |
| United Kingdom | 0.0635 | verify | 0 | billed in GBP on some accounts (about £0.046) |
| Germany | 0.1365 | verify | 0 | |
| Pakistan | verify | verify | 0 | not on the summaries found; Meta prices it in a regional band: look it up on Meta's rate card |
| Range, all markets | 0.0109 (Turkey) – 0.1597 (Netherlands) | | | |

BSPs such as Twilio add their own per-message fee; the Cloud API direct has none.

## Email (Amazon SES)

| Item | Price |
|---|---|
| Outbound email | 0.10 per 1,000 |
| Inbound (reply parsing) | 0.10 per 1,000, plus 0.09 per 1,000 256-KB chunks |
| Dedicated IP (optional, not needed at this volume) | about 25 a month |
| SNS notifications to HTTPS | first 100,000 a month free |

## AI (Anthropic, Claude Opus 5.5: 4 per million input tokens, 20 per million output)

| Use | Tokens per call (approx.) | Cost per call | Calls |
|---|---|---|---|
| Categorisation fallback (P2), only below 0.7 confidence | 600 in, 80 out | about 0.004 | a minority of leads |
| Email personalisation line (P3) | 400 in, 60 out, plus some thinking at low effort | about 0.003–0.005 | one per recipient per campaign |
| CRO conversation turn (P4, estimate) | 3,000 in, 300 out | about 0.018 | about 4 per conversation → about 0.07 a conversation |

## AWS (eu-west-1, as built in P6)

Estimates in US dollars from list prices; check them with the AWS Pricing Calculator for the
account, and against the first month's bill (AWS Budgets alerts at 80% and 100%).

| Item | Production | Staging (scaled to zero overnight) |
|---|---|---|
| ECS Fargate: web and api ×2, api-worker, extractor, extractor-worker, agents, each with a collector sidecar | 100–160 | 15–35 |
| RDS PostgreSQL 17, db.t4g.small, 50 GB (production Multi-AZ) | 70–90 | 15–25 (keeps running) |
| ElastiCache Redis cache.t4g.micro | 15 | 15 |
| NAT gateway (one) and its data | 35–45 | 35–45 |
| Internal load balancer, CloudFront, WAF (managed rules) | 35–50 | 20–30 |
| CloudWatch logs, Secrets Manager, KMS, ECR, backups (+ weekly copy to eu-central-1) | 15–30 | 5–10 |
| **Total** | **about 270–390** | **about 105–160** |
| Monitoring: Managed Prometheus and X-Ray (Sentry free plan; Managed Grafana optional, about 9 per editor) | 15–30 | 5–10 |

Staging's floor is the NAT gateway, Redis and the database, which don't scale to zero. To cut
it further, destroy staging between uses (`terraform destroy`) and recreate it when needed.

## Monthly estimate

| Item | 100 leads | 1,000 leads | Formula |
|---|---|---|---|
| Emails (3 touches per lead) | 0.03 | 0.30 | leads × 3 × 0.0001 |
| Personalisation | 0.50 | 5 | leads × 3 × 0.0017 (one line reused across touches: ÷3) |
| WhatsApp templates (20% opt in, 2 templates each, UAE rate) | 2.30 | 23 | leads × 0.2 × 2 × rate |
| CRO conversations (10% reply) | 0.70 | 7 | leads × 0.1 × 0.07 |
| AWS (production) | 270–390 | 270–390 | fixed at this scale |

At this volume, AWS hosting is nearly the whole bill; messaging and AI are a few dollars.

## Sources

- [WhatsApp Business API pricing by country, December 2026](https://inite.ai/en/research/whatsapp-pricing)
- [WhatsApp Business API pricing 2026 (eesel)](https://www.eesel.ai/blog/whatsapp-business-api-pricing)
- [WhatsApp Marketing Message Cost 2026 (Blueticks)](https://blueticks.co/blog/whatsapp-business-pricing-marketing-messages-2026)
- [WhatsApp API pricing by country 2026 (adjoltz)](https://adjoltz.com/whatsapp-api-pricing)
- Meta's own rate card: developers.facebook.com → WhatsApp → Pricing
- Amazon SES pricing: aws.amazon.com/ses/pricing
- Anthropic model pricing: platform.claude.com pricing page
