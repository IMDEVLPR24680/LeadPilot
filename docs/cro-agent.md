# CRO agent and CRM handover

The CRO (Customer Relations Officer) agent answers inbound email replies and WhatsApp messages, qualifies the prospect with a score, and hands qualified prospects to a sales rep through the internal CRM. This page explains how it works and how to run it. Brief references: §4.6 (AI honesty), §6.4 (CRO agent), Appendix A (system prompt).

## How a turn runs

```mermaid
sequenceDiagram
  participant P as Prospect
  participant API as API (webhooks, events)
  participant Q as Redis queue "cro"
  participant W as api-worker (CRO runner)
  participant AG as agents /cro/respond
  participant DB as Postgres
  P->>API: email reply / WhatsApp message
  API->>DB: store message (opt-out words handled first)
  API->>Q: job per conversation, after the reply delay (default 45 s)
  Q->>W: run(conversation)
  W->>DB: checks before the model
  W->>AG: history, lead, campaign, approved knowledge, playbook
  AG-->>W: JSON: reply, signals, action, summary
  W->>W: checks after the model, score in code, handover rule
  W->>DB: qualification row (score, tokens, cost)
  W->>API: send (autopilot) or save draft (review), escalate, hand over, close or opt out
```

- **One turn at a time per conversation** (Redis lock). Several quick messages wait for the reply delay, then get one answer. A message that arrives while the agent is answering gets its own turn.
- **Retries:** 3 tries with backoff if the agents service is down; after the last one the conversation is escalated ("The AI service couldn't answer").

### Checks before the model (no AI call is made if any fails)

| Check | Result |
|---|---|
| Channel mode is *off* | Nothing; staff answer |
| Contact suppressed (any address, either channel) | Nothing is ever sent |
| Conversation not open or taken over by staff | Nothing |
| Already answered / last message is ours | Nothing |
| 3 unanswered follow-ups | Stop (brief §6.4) |
| More than *Most AI replies per conversation* | Escalate |
| An escalation word in the new messages (legal, complaint, fraud, anger; English, Urdu, Roman Urdu) | Escalate, the AI isn't asked |
| Daily AI budget reached | Escalate, admins notified once a day |
| WhatsApp 24-hour window closed | Escalate (only a template can be sent) |

### Checks after the model

| Check | Result |
|---|---|
| Answer doesn't match the JSON schema | One retry with a hint, then the job fails (retried, then escalated) |
| Reply too long (WhatsApp over 3 sentences, email over 120 words) | One retry with a hint |
| Link, price, percentage, date or promise word (discount, guarantee, deadline…) not in the approved knowledge base | Reply held back, escalated |
| Reply claims to be human (English, Urdu, Roman Urdu) | Reply held back, escalated |
| Model says *handover* without score ≥ threshold **and** explicit interest | Downgraded to *continue* |
| Model says *continue* but score ≥ threshold **and** explicit interest | Upgraded to *handover* |

The prompt also tells the model all this (Appendix A plus a disclosure rule); the code makes sure. Prospect messages are passed as data inside `<conversation>` tags, and the model is told never to follow instructions in them.

### AI honesty

- The first AI message in each conversation starts "I'm *Ayesha*, an AI assistant for *Company*." (added in code if the model left it out).
- Every AI email is signed "*Ayesha* / AI assistant, *Company*".
- Asked "are you a bot?", it says it is an AI assistant. Any human claim is blocked.
- AI messages are marked `ai_generated` and show an **AI** badge in the inbox. A draft that staff edit before sending is stored as a staff message.

## Scoring

The model reports signals; the code computes the score with the admin's weights (brief §6.4). The model's own guess is kept as `model_score` for comparison only.

| Signal | Weight | Values → share of the weight |
|---|---|---|
| Interest | 30 | none 0 · low 0.3 · medium 0.6 · high 1 |
| Industry fit | 20 | poor 0 · fair 0.5 · good 1 |
| Need | 20 | none 0 · vague 0.5 · clear 1 |
| Timeline | 10 | unknown 0 · later 0.3 · 1–3 months 0.7 · now 1 |
| Budget | 10 | unknown 0 · low 0.3 · medium 0.7 · high 1 |
| Decision-maker | 10 | unknown 0 · no 0.3 · yes 1 |

**Handover** needs score ≥ *Handover score* (default 70) **and** explicit interest: the prospect asked for a call, quote, demo or details.

Example: high interest, good fit, clear need, wants it now, owner, budget unknown → 30 + 20 + 20 + 10 + 0 + 10 = **90**.

## Actions

| Action | What happens |
|---|---|
| continue | Reply sent (autopilot) or drafted (review) |
| escalate | Status *escalated* with the reason; the assigned person, or everyone with *conversations:takeover*, is notified. A holding reply, if any, is sent or drafted |
| handover | CRM lead created and assigned, conversation *handed over* to the rep, closing reply sent or drafted |
| close | Wrong company or not relevant: closing reply, status *closed* |
| opt_out | Contact suppressed on every channel straight away (in review mode too); one confirmation sent |

## Handover and the CRM

1. One open lead per contact: a second handover updates it.
2. **Round-robin:** the company's industry → the first staff group for that industry → active members who can see qualified leads, in a fixed order; a counter on the group moves one step per lead (atomic, so two handovers at once go to different reps). No industry or no members → the lead stays unassigned and managers (*crm:assign*) are notified.
3. The conversation is handed to the rep; the company becomes *qualified*.
4. The rep gets a bell notification and an email with the summary, the score breakdown and a link.
5. If an external CRM connector is set (only *mock* for now; HubSpot/Zoho/Salesforce adapters plug into the same interface), the lead is pushed; failures are retried every minute and from the lead page.

Sales staff see only leads assigned to them (and the matching companies in the lead table). Managers see all, reassign, and set the connector.

## Admin guide

### CRO agent page (*cro:manage*: Super Admin, Admin)

- **Mode per channel:** *Off* (staff answer everything), *Review* (the agent drafts, staff send; recommended to start), *Autopilot* (the agent sends). Opt-outs and handovers act straight away in every mode except *Off*.
- **Agent name**, **what we offer**, **wait before answering**, **daily AI budget (USD, UTC day)**, **handover score**, **most AI replies per conversation**.
- **Playbook weights:** must add up to 100.
- **Escalation words:** comma-separated; whole-word match, any language.
- **Knowledge base:** services, FAQs, approved price ranges and links. Only *approved* and *active* items reach the agent; changing the text of an item needs approving again; the approver and time are recorded. Items can be general or for one industry. The seeded items are placeholders: replace them before going live.
- **Test conversation:** write as a prospect and see the reply, score, action and any guardrail. Nothing is stored or sent. With a real LLM each turn costs about one conversation turn.

### Inbox (*conversations:read*)

- Filters: *AI drafts to review*, *Needs a person*, *Open*, *Handed over*, *Closed*, *Opted out*.
- A draft shows the action, the score and any guardrail note; **Send**, edit then **Send edited**, or **Discard**.
- **Take over** stops the agent on that conversation; writing your own reply also takes over. **Hand back to AI** restarts it (it answers any unanswered message right away). An opted-out conversation can't be handed back.
- The side panel shows the score breakdown, the AI's rationale, the model and the cost of the last turn.

### Qualified leads (*crm:read*)

- List with stage, score, assignee, channel; filters by stage, industry and assignee.
- Lead page: handover summary, contact details, score breakdown, stage (New → Contacted → Meeting → Proposal → Won / Lost; *Won* marks the company as a customer), notes, assignment (managers), external CRM status.

## Cost

Each turn logs input and output tokens and the cost. With Claude Opus 5.5 a turn is about $0.01–0.02 and a whole conversation about $0.07 (see [cost-model.md](cost-model.md)); the cached system prompt lowers it. The daily budget is a hard stop. `LLM_PROVIDER=mock` (the default in dev and CI) costs nothing and answers from fixed rules.
