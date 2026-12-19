# LeadPilot: Phase 4 (CRO agent + CRM) plan

Status: **built.** Approved with the recommended answers: internal CRM with a connector interface (A), review mode first, AI disclosure in the first message, placeholder knowledge base. See [cro-agent.md](cro-agent.md) for what was built and [phase-4-demo.md](phase-4-demo.md) to try it.

Done when (from the brief): simulated conversations produce correct scores and actions, and qualified leads reach the assigned staff member with a summary.

What Phase 3 already gives us: every inbound email reply and WhatsApp message lands in a conversation (`conversations`, `messages`), opt-out words are handled before anything else, the 24-hour window is tracked, staff can reply from the inbox, and the `qualifications` and `crm_leads` tables exist (empty). Phase 4 adds the agent that answers, scores and hands over.

## 1. Decisions I need from you

### 1.1 CRM

Your earlier answer was "I don't know", so I'd keep it simple.

| Option | What it means |
|---|---|
| **A. Internal CRM only (recommended)** | Qualified leads, assignment, stages and notes live in LeadPilot. I build the connector interface plus a mock connector that proves it works, so HubSpot, Zoho or Salesforce can be added later without changing the rest. |
| B. Internal + HubSpot | Same, plus a working HubSpot adapter (free CRM tier is enough). Needs a HubSpot account and a private-app token to test live. |
| C. Internal + Zoho or Salesforce | As B, for one of those. Salesforce needs a paid edition with API access. |

### 1.2 Does the agent send on its own?

| Option | What it means |
|---|---|
| **A. Review mode first, then autopilot (recommended)** | A setting per channel. In *review* mode the agent writes the reply, the score and the action, and a staff member sends, edits or discards the reply from the inbox. Switch to *autopilot* once you trust the knowledge base. Escalations and handovers work the same in both. |
| B. Autopilot from the start | The agent replies automatically (after a short delay, §2.2). |

In dev and tests the default is autopilot with the mock agent.

### 1.3 Say up front that it's an AI

The brief says the agent must answer honestly when asked. You are aiming at most countries, and the EU AI Act (Article 50, in force since August 2026) asks systems that talk with people to tell them it's an AI unless that's obvious. I recommend the agent's **first** message in each conversation says so in a short phrase ("I'm Ayesha, an AI assistant for …"), and every AI email is signed "AI assistant". **Recommended: yes.**

### 1.4 Knowledge base content

The agent may only use facts you approve. Before a live run I need:
- agent name, and a one-line summary of your services;
- services (a short paragraph each);
- FAQs;
- **approved price ranges**, if you want the agent to give any (otherwise it says a team member will confirm and escalates);
- links it may send (website, booking page, brochure).

Placeholders are fine until then, like the Phase 3 sending details. You'll enter these in the console (§5), not in code.

## 2. How a conversation runs

```mermaid
sequenceDiagram
  participant P as Prospect
  participant API as API (events)
  participant W as api-worker (cro queue)
  participant AG as agents /cro/respond
  participant S as Staff
  P->>API: reply (email / WhatsApp)
  API->>API: opt-out words? suppress + stop (Phase 3)
  API->>W: cro job (delayed ~45 s, de-duplicated per conversation)
  W->>W: guardrail checks before the AI (§3.1)
  W->>AG: history, lead, campaign, knowledge base, playbook
  AG-->>W: JSON: reply, signals, action
  W->>W: validate, compute score, guardrail checks after the AI (§3.2)
  alt continue
    W->>P: reply (queued through the Phase 3 send path)
  else escalate
    W->>S: notify; conversation → escalated; agent stops
  else handover
    W->>S: crm_lead + round-robin assignee + email and bell notification
  else close / opt_out
    W->>API: close, or suppress on every channel
  end
```

### 2.1 When the agent acts

- Only on conversations where `assigned_agent = cro`, status `open`, the contact isn't suppressed and CRO is enabled for that channel.
- Only on inbound messages. The agent never starts a conversation; first contact is still a campaign (Phase 3).
- A human taking over (§4) stops it at once. **Hand back to AI** lets it continue.

### 2.2 Timing

- The job waits about 45 seconds (setting), so several quick messages get one answer, and replies don't look instant and mechanical.
- One job per conversation at a time (BullMQ job id per conversation + Redis lock), so two workers can't answer twice.
- WhatsApp: if the 24-hour window has closed by the time the reply is ready, the reply is not sent and the conversation is escalated.

### 2.3 Follow-ups

"Stop after 3 unanswered follow-ups" is enforced in Phase 4: the counter (already in `conversations.unanswered_followups`) blocks any further unprompted message after 3. Scheduling the follow-ups ("no reply in 3 days → WhatsApp follow-up") is the Phase 5 rule engine.

## 3. Guardrails (in code, not only in the prompt)

The prompt (Appendix A of the brief) asks the model to behave; the code makes sure.

### 3.1 Before calling the AI

| Check | Result |
|---|---|
| Contact suppressed / opted out | no call, nothing sent |
| Conversation not assigned to the CRO, or escalated, handed over or closed | no call |
| 20 AI turns in this conversation already | escalate ("long conversation") |
| Message mentions lawyer, legal, contract, complaint, refund, court… (English, Urdu, Roman Urdu word list, editable) | escalate without calling the AI |
| Daily AI budget reached (setting, USD) | escalate, admins notified |

### 3.2 After the AI answers

| Check | Result |
|---|---|
| JSON doesn't match the schema (validated in the agents service **and** again in the API with zod) | one retry, then escalate |
| Reply has a link not in the knowledge base | escalate, reply not sent |
| Reply has a price, percentage, discount or date not in the knowledge base | escalate, reply not sent |
| Reply claims to be human ("I am a person", "not a bot"…) | escalate, reply not sent |
| Too long: over 3 sentences on WhatsApp, over 120 words by email | one retry asking for shorter, then escalate |
| Action `handover` but the computed score is under the threshold or there is no explicit interest | changed to `continue` |
| Score at or over the threshold with explicit interest, but the model said `continue` | changed to `handover` |

Inbound text is untrusted: it goes into the prompt as quoted conversation, the agent has no tools, and everything it can do is limited to the five actions above.

### 3.3 Scoring: computed in code from the model's signals

Appendix A has the model output a 0–100 score. Models are inconsistent at arithmetic and the weights are admin-editable, so I'd have the model judge each **signal** (interest none/low/medium/high, industry fit poor/fair/good, intent, budget, timeline, decision-maker) and compute the score in code from the playbook weights:

| Signal | Weight (editable) | Value per answer |
|---|---|---|
| Interest | 30 | none 0 · low 0.3 · medium 0.6 · high 1 |
| Industry fit | 20 | poor 0 · fair 0.5 · good 1 |
| Intent / need | 20 | from the model's need judgement: none 0 · vague 0.5 · clear 1 |
| Timeline | 10 | unknown 0 · later 0.3 · 1-3 months 0.7 · now 1 |
| Budget | 10 | unknown 0 · low 0.3 · medium 0.7 · high 1 |
| Decision-maker | 10 | unknown 0 · no 0.3 · yes 1 |

The model's own score is stored next to it for comparison. Handover: score ≥ threshold (default 70) **and** explicit interest (asked for a call, quote, demo or details), which the model reports as a separate yes/no.

## 4. Inbox and human takeover

- Each AI message has an **AI** badge; the side panel shows the latest qualification with the score broken down by signal and the rationale.
- **Take over** (`conversations:takeover`): the agent stops; the conversation is assigned to you.
- **Hand back to AI**: the agent resumes on the next inbound message.
- Review mode: the AI's draft appears above the reply box with **Send**, **Edit** and **Discard**; its action (escalate, handover…) is shown and can be applied with one click.
- Escalated conversations get their own filter and a reason ("asked about pricing", "complaint", "invalid output"…).

## 5. Knowledge base and playbook (console)

New page **CRO agent** (`cro:manage`):
- Agent settings: name, service summary, on/off and review/autopilot per channel, reply delay, daily AI budget, model.
- Knowledge base items: type (service, FAQ, price range, link), title, text, industry (optional), **approved** flag. Only approved items reach the agent. Edits reset approval; approval is audited.
- Playbook: the weights (must add up to 100), the handover threshold, escalation words.
- **Test conversation**: chat with the agent as a fake prospect against the current knowledge base, see the JSON for each turn; nothing is stored or sent.

## 6. Handover and the CRM

On `handover`:
1. A `qualification` row (already written every AI turn) is linked to a new `crm_lead` for the company and contact; conversation → `handed_over`; company status → `qualified`.
2. **Assignment**: round-robin within the staff group for the lead's industry (`groups.industry_id`, `rr_cursor` already exist), skipping disabled users. No group or no members → admins with `crm:assign` are notified to assign by hand.
3. **Notification**: a bell notification and an email to the assignee (through the Phase 3 email provider, so Mailpit in dev) with the agent's handover summary, the score breakdown and a link.
4. **External CRM**: if a connector is configured, the lead is pushed and `external_crm_id` stored; failures are retried by the worker and shown on the lead.
5. Audit rows for each step.

**Qualified leads** page (`crm:read`): list with filters (stage, industry, assignee, score), detail with the conversation, the qualification history and notes; **Assign / reassign** (`crm:assign`); stages: new → contacted → meeting → proposal → won / lost. Sales staff see only leads assigned to them (their role's data scope), and only those conversations.

Connector interface: `pushLead(lead) → externalId`, `updateStage(externalId, stage)`, `verify()`. Mock connector in dev; real adapters per §1.1.

## 7. Agents service (`/services/agents`)

- `POST /cro/respond` (service token): input conversation history (last 30 messages, oldest first), lead and company fields, campaign name and template text, approved knowledge base, playbook, channel, language hint. Output: the brief's JSON, plus `explicit_interest: bool`.
- Pydantic models validate the output; the Anthropic client uses structured output (JSON schema), `claude-opus-5-5`, adaptive thinking at **medium** effort (sales conversations need judgement), refusal fallback enabled, and prompt caching on the system prompt + knowledge base (they repeat every turn).
- **Mock agent** for dev and tests: deterministic, rule-based on keywords ("price" → escalate, "call me", "send a quote" → high interest…), so the e2e tests and the demo don't need an API key and always give the same result.
- Language: replies in the prospect's language (English, Urdu, Roman Urdu), detected from the last messages.
- Prompt from Appendix A, with the AI disclosure rule (§1.3) and the explicit-interest field added.

## 8. Data model changes

| Table | Change |
|---|---|
| `cro_settings` (new, one row) | agent_name, service_summary, enabled_email, enabled_whatsapp, mode_email/whatsapp (review / autopilot), reply_delay_s, daily_budget_usd, model, handover_threshold, weights_json, escalation_words |
| `knowledge_items` (new) | id, type, title, body, industry_id, approved, approved_by, approved_at, active |
| `qualifications` | + explicit_interest, model_score, signals_json, model, input_tokens, output_tokens, cost_usd, message_id |
| `conversations` | + escalation_reason, ai_turns, ai_draft (review mode: text + action, encrypted) |
| `messages` | + qualification_id |
| `crm_leads` | + stage enum, handover_summary (encrypted), assigned_at, push_status, push_error |
| `crm_notes` (new) | id, crm_lead_id, author_id, body (encrypted), created_at |
| `crm_connectors` (new) | id, kind, config (encrypted), active |
| permissions | + `cro:manage`, `crm:update` |

## 9. API endpoints (prefix `/api/v1`)

| Endpoint | Permission |
|---|---|
| `GET/PUT /cro/settings`, `GET/POST/PATCH/DELETE /cro/knowledge`, `POST /cro/knowledge/:id/approve`, `POST /cro/test` | `cro:manage` |
| `POST /conversations/:id/takeover`, `POST /conversations/:id/handback` | `conversations:takeover` |
| `POST /conversations/:id/draft/send`, `.../draft/discard` | `conversations:reply` |
| `GET /crm/leads`, `GET /crm/leads/:id` | `crm:read` (scoped) |
| `PATCH /crm/leads/:id` (stage), `POST /crm/leads/:id/notes` | `crm:update` |
| `POST /crm/leads/:id/assign` | `crm:assign` |
| `GET/PUT /crm/connector`, `POST /crm/connector/verify` | `crm:assign` |

## 10. Tests

- **Scoring unit tests**: weights → score, threshold edge cases (69/70), handover needs explicit interest, action overrides.
- **Guardrail unit tests**: links, prices, human claims, length per channel, escalation words in three languages.
- **Scenario suite** (the acceptance check): about 12 scripted conversations with expected score band and action, run against the mock agent in CI. For example: interested decision-maker asking for a call → handover; asks for a discount → escalate; "are you a bot?" → honest answer, continue; angry complaint → escalate; "not interested" → opt_out; wrong industry → low score, close; Roman Urdu interest → handover.
- The same scenarios as an **optional live eval** against Claude (`pnpm eval:cro`), never in CI. It spends real tokens (about $0.10 per scenario), so I'll ask before running it.
- **API e2e**: inbound → agent reply sent; takeover stops it; review-mode draft; handover → crm_lead, round-robin across two staff, email in the outbox, bell notification; sales staff only see their leads; suppressed contact never answered.
- **Playwright**: WhatsApp simulator message → AI reply in the inbox → handover → the sales staff member signs in and sees the lead with its summary.

## 11. Docs

CRO agent design (prompt, guardrails, scoring, cost per conversation), admin manual pages for the knowledge base and qualified leads, phase-4 demo script, runbook (agent stuck, budget reached, escalation queue), security (prompt injection, AI disclosure), architecture and README updates.

## 12. Cost at your volume

From [cost-model.md](cost-model.md): about $0.07 per conversation with Claude Opus 5.5 (prompt caching lowers it). At ~10 replying prospects a month that is under $1; the daily budget setting caps it either way.

## 13. What I need from you

1. CRM: **A**, B or C (§1.1).
2. Sending: **review mode first**, or autopilot (§1.2).
3. AI disclosure in the first message: **yes** or no (§1.3).
4. Knowledge base content now, or placeholders for now (§1.4).
5. Your "go".
