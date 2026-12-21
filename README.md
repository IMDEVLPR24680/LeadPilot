# LeadPilot

AI automation platform for B2B lead generation and customer engagement: compliant lead extraction, a categorised lead database, email and WhatsApp outreach, an AI Customer Relations Officer that qualifies leads, and CRM handover to staff.

The full brief is in [CLAUDE.md](CLAUDE.md). Build progress:

| Phase | Scope | Status |
|---|---|---|
| P1 Foundation | Monorepo, docker compose, Prisma schema, auth + 2FA, RBAC, admin shell, audit, CI | **Done**: verified locally, CI green |
| P2 Extraction + DB | Connectors, normalisation, dedupe, categorisation, lead table | **Done**: verified locally ([plan](docs/phase-2-plan.md), [demo](docs/phase-2-demo.md)) |
| P3 Email + WhatsApp | Provider adapters, templates, campaigns, tracking, suppression | **Done**: verified locally with mock providers ([plan](docs/phase-3-plan.md), [demo](docs/phase-3-demo.md), [WhatsApp design](docs/whatsapp-integration.md), [costs](docs/cost-model.md)) |
| P4 CRO + CRM | Agent, scoring, inbox, handover | **Done**: verified locally with the mock LLM ([plan](docs/phase-4-plan.md), [demo](docs/phase-4-demo.md), [CRO design and admin guide](docs/cro-agent.md)) |
| P5 Automation + Analytics | Rule engine, dashboards | **Done**: verified locally ([plan](docs/phase-5-plan.md), [demo](docs/phase-5-demo.md), [automation](docs/automation.md), [analytics](docs/analytics.md)) |
| P6 Hardening + Launch | Load test, backups, WAF, deploy | **Built and verified locally**: load tests on 1M leads, restore drill, Terraform and deploy pipeline ([plan](docs/phase-6-plan.md), [demo](docs/phase-6-demo.md), [results](docs/load-test-results.md)). The production deploy waits for your AWS account ([deployment guide](docs/deployment.md)) |

## Quick start

See [docs/runbook.md](docs/runbook.md). Short version, once Node 22, pnpm, Docker and Git are installed:

```powershell
Copy-Item .env.example .env
pnpm install
pnpm stack:up
```

Then open http://localhost:3000 and sign in as `admin@leadpilot.local` with `SEED_ADMIN_PASSWORD` from `.env`.

## Layout

```
apps/web            Next.js 15 admin console
apps/api            NestJS API (auth, RBAC, audit; leads, campaigns, CRM from P2+)
services/extractor  Python extraction + categorisation
services/agents     Python CRO agent
packages/shared     Shared permissions, roles, zod schemas, types
infra               docker compose, Dockerfiles
docs                Architecture, security, runbook, demo scripts
```

## Docs

- [Architecture](docs/architecture.md)
- [Security](docs/security.md)
- [Runbook](docs/runbook.md)
- [Phase 1 plan](docs/phase-1-plan.md) · [Phase 1 demo](docs/phase-1-demo.md)
- [Phase 2 plan](docs/phase-2-plan.md) · [Phase 2 demo](docs/phase-2-demo.md)
- [Phase 3 plan](docs/phase-3-plan.md) · [Phase 3 demo](docs/phase-3-demo.md) · [WhatsApp integration](docs/whatsapp-integration.md) · [Cost model](docs/cost-model.md)
- [Phase 4 plan](docs/phase-4-plan.md) · [Phase 4 demo](docs/phase-4-demo.md) · [CRO agent and CRM](docs/cro-agent.md)
- [Phase 5 plan](docs/phase-5-plan.md) · [Phase 5 demo](docs/phase-5-demo.md) · [Automation engine](docs/automation.md) · [Analytics](docs/analytics.md)
- [Phase 6 plan](docs/phase-6-plan.md) · [Phase 6 demo](docs/phase-6-demo.md) · [Load-test results](docs/load-test-results.md) · [Deployment guide](docs/deployment.md) · [Monitoring](docs/monitoring.md)
- [Admin manual](docs/admin-manual.md) · [Phase timeline](docs/timeline.md)
- OpenAPI: [docs/openapi.json](docs/openapi.json) (checked in CI); http://localhost:4000/docs while the API runs in dev while the API runs in dev, or `pnpm --filter @leadpilot/api openapi:export` → `docs/openapi.json`
