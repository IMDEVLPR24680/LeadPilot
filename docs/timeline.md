# Phase timeline

The build ran in six phases (brief §8). Each phase started after a written plan was approved and
ended with docs, a demo script and green CI. Dates are when each phase was committed.

```mermaid
gantt
  dateFormat YYYY-MM-DD
  axisFormat %d %b
  section Build
  P1 Foundation              :done, p1, 2026-12-19, 1d
  P2 Extraction + DB         :done, p2, 2026-12-19, 1d
  P3 Email + WhatsApp        :done, p3, 2026-12-19, 1d
  P4 CRO + CRM               :done, p4, 2026-12-19, 1d
  P5 Automation + Analytics  :done, p5, 2026-12-19, 1d
  P6 Hardening + launch prep :done, p6, 2026-12-20, 1d
  section Owner (go-live)
  AWS account, domain, bootstrap        :o1, after p6, 3d
  Staging deploy, restore drill          :o2, after o1, 2d
  SES production access, Meta approval   :o3, after o1, 14d
  Knowledge base, consent rules          :o4, after p6, 10d
  Production deploy (DRY_RUN on)         :o5, after o2, 2d
  Pilot campaign                         :o6, after o3, 7d
```

| Phase | Commit | Delivered | Plan and demo |
|---|---|---|---|
| P1 Foundation | `1e54c98` | Monorepo, docker compose, Prisma schema, auth with TOTP 2FA, RBAC, admin shell, audit log, CI | [plan](phase-1-plan.md), [demo](phase-1-demo.md) |
| P2 Extraction + DB | `de135b2` | Connector interface, Google Places, polite crawler, normalisation, dedupe, categorisation, review queue, lead table | [plan](phase-2-plan.md), [demo](phase-2-demo.md) |
| P3 Email + WhatsApp | `a900e0e` | SES and Meta adapters, templates, campaigns, throttling, tracking, webhooks, suppression, 24-hour window | [plan](phase-3-plan.md), [demo](phase-3-demo.md) |
| P4 CRO + CRM | `84181f1` | CRO agent with validated JSON, scoring, guardrails, unified inbox, takeover, handover, internal CRM | [plan](phase-4-plan.md), [demo](phase-4-demo.md) |
| P5 Automation + Analytics | `e173c50` | Rule engine, event and time triggers, dead letters, analytics dashboards | [plan](phase-5-plan.md), [demo](phase-5-demo.md) |
| P6 Hardening + launch prep | this phase | Multi-instance safety, scale fixes, monitoring, Terraform, deploy pipeline, load tests on 1M leads, restore drill, production docs | [plan](phase-6-plan.md), [demo](phase-6-demo.md), [results](load-test-results.md) |

## From here to live

The owner rows in the chart are estimates; the slowest items are outside LeadPilot's control.

| Step | Who | Typical time | Guide |
|---|---|---|---|
| AWS account, MFA, budget, bootstrap | Owner | a day | [deployment.md §1–2](deployment.md#1-before-you-start-owner) |
| Staging deploy, first restore drill | Owner, with these docs | a day | [deployment.md §3, §5](deployment.md#3-staging) |
| SES production access | AWS review | 1–3 days, sometimes longer | [go-live](deployment.md#6-go-live) |
| Meta Business verification, number, template approval | Meta review | days to two weeks | [whatsapp-integration.md](whatsapp-integration.md) |
| Knowledge base, consent rules per country | Owner | a week or two | [admin manual](admin-manual.md#cro-agent-cromanage) |
| Production deploy with DRY_RUN on | Owner | an hour | [deployment.md §4](deployment.md#4-production) |
| Pilot: one industry, one city, a few hundred leads | Owner | a week | [go-live](deployment.md#6-go-live) |
