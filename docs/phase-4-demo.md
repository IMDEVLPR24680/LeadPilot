# Phase 4 demo script

About 20 minutes. Everything stays local: `DRY_RUN=true`, `LLM_PROVIDER=mock` (the agents service answers from fixed rules, at no cost), WhatsApp is played from the **WhatsApp simulator** page and email goes to Mailpit (http://localhost:8025).

Acceptance (from the brief): simulated conversations produce correct scores and actions, and qualified leads reach the assigned staff member with a summary.

To try the real model instead, set `LLM_PROVIDER=anthropic` and `ANTHROPIC_API_KEY` in `.env` and restart `agents`. Each AI turn then costs about $0.01–0.02; keep the daily budget low.

## 0. Start

```powershell
docker compose --env-file .env -f infra/docker-compose.yml --profile app up -d --build --wait
```

The `migrate` service applies the Phase 4 migration and re-runs the seed, which adds the CRO settings (both channels in *review*), the placeholder knowledge base and a second textile rep (`sales.textile2@leadpilot.local`). The `api-worker` now also runs the CRO queue.

Sign in as the super admin (2FA) for steps 1–4; the sales reps for step 5.

## 1. CRO agent page

**Administration → CRO agent.**
- Status tiles: AI provider (*mock*), the mode of each channel (both *review* to start), today's spend against the budget.
- Knowledge base: four placeholder items, all approved. Add an FAQ (e.g. "Turnaround: most projects start within two weeks"): it shows **needs approval** and the agent can't use it until you click **Approve**. Edit its text: it needs approving again.
- Playbook: change a weight so the total isn't 100: **Save** is disabled.
- Set **WhatsApp** to *Autopilot*, **Wait before answering** to `0`, save.

## 2. Test conversation (nothing stored or sent)

At the bottom of the CRO agent page, channel WhatsApp, industry Textile:

| Prospect says | Expect |
|---|---|
| `Are you a bot?` | Says it is an AI assistant; action *continue* |
| `How much does it cost?` | Action *escalate* (pricing goes to a person) |
| `This is a scam, I'll call my lawyer` | *escalate* before the AI is asked: "Mentions "scam"…" |
| `Not interested, stop messaging` | *opt_out* |
| Reset, then `Yes please, send a quote and call me. I am the owner and we need it this month.` | Score **90** (30+20+20+10+0+10), action *handover* |

The first reply always starts "I'm Ayesha, an AI assistant for …".

## 3. A WhatsApp conversation on autopilot

1. **WhatsApp simulator:** from `+923001234567`, profile name `Demo Weaving`, message `Salam, we need a new ERP for our weaving mills. Tell me more?` → **Receive message**.
2. **Leads:** find *Demo Weaving* and set its industry to **Textile** (inbound numbers arrive without one; round-robin picks the rep by industry).
3. **Conversations:** open *Demo Weaving*. Within a few seconds the agent's reply appears with an **AI** badge, starting with the AI introduction. The side panel shows the score and its breakdown.
4. Simulator, same number: `Yes please, send a quote and call me. I am the owner and we need it this month.`
5. The conversation turns *handed over*, with **Open the lead**. The lead page shows the summary, score 90, and **Assigned to** one of the two textile reps.
6. Mailpit has an email to that rep: "New qualified lead: Demo Weaving", with the summary, the score breakdown and a link.

Send a second hot lead from another number (filed under Textile too): it goes to the **other** rep.

## 4. Guardrails and review mode

1. Simulator, new number: `This is fraud, I want to complain`. The conversation shows **Needs a person** with the reason, and the AI wasn't called (the qualification panel stays empty).
2. Set **WhatsApp** back to *Review*. Simulator, new number: `What services do you offer?` In **Conversations → AI drafts to review** the draft waits: edit it and **Send edited** (stored as your message), or **Discard**.
3. **Take over** a conversation: the agent stops; new messages from that prospect aren't answered by the AI. **Hand back to AI**: it answers the waiting message.
4. Simulator, new number: `Not interested, please remove me`. The contact is on the **Suppression list** at once, with one confirmation message; the conversation can't be handed back to the agent.

## 5. The sales rep

Sign in as the assigned rep (`sales.textile@…` or `sales.textile2@…`).
- **Qualified leads** lists only their leads. Open *Demo Weaving*: summary, contact, score breakdown.
- Add a note, move the stage to *Contacted*.
- The other rep doesn't see it; **Leads** shows each rep only the companies of their qualified leads.

As a manager (`campaigns@leadpilot.local`): reassign the lead to the other rep (they get a notification and an email). As the super admin: in the API (`PUT /api/v1/crm/connector {"kind":"mock"}`) turn on the mock CRM connector; new leads then show an external CRM id.

## Automated checks

| Suite | Covers |
|---|---|
| `apps/api/src/cro/*.spec.ts` | Score maths, handover rule, escalation words, reply checks (links, prices, dates, promises, human claims, length), disclosure, retries |
| `apps/api/test/cro.e2e-spec.ts` | 21 scenarios through the real API with a scripted agent: autopilot, disclosure once, handover + round-robin + email, sales scope, stages/notes/reassign, CRM push and retry, escalation words, invented price, opt-out, suppressed contact, budget, review drafts, takeover/hand back |
| `services/agents/tests/test_cro.py` | Prompt building, mock scenarios (English, Urdu, Roman Urdu), Anthropic request shape and cost, invalid answers |
| `apps/web/e2e/cro.spec.ts` | The flow above in a browser against the full stack |
