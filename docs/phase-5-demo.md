# Phase 5 demo: automation + analytics

Shows the acceptance check: the rule "no reply in 3 days → WhatsApp follow-up" fires correctly, and the dashboards show live metrics. About 10 minutes.

Everything runs locally with `DRY_RUN=true`: nothing leaves your machine. Emails land in Mailpit (http://localhost:8025); WhatsApp goes to the mock provider.

## 0. Start

```powershell
docker compose --env-file .env -f infra/docker-compose.yml --profile app --profile fixtures up -d --build --wait
```

Open http://localhost:3000 and sign in as **campaigns@leadpilot.local** (Campaign Manager; password `SEED_DEMO_PASSWORD` from `.env`).

## 1. The dashboard

**Dashboard** shows *Last 7 days*: new leads, messages sent, email reply rate and leads handed to sales. **Analytics** opens the full page.

## 2. Build the rule

1. **Automation**. The three example rules are **Off**: new rules never start on their own.
2. **New rule**:
   - Name: *No reply 3 days → WhatsApp*.
   - Trigger: *No reply for some days*, 3, after our message on *Email*.
   - Action: *Send a template*, WhatsApp, *WhatsApp follow-up*.
3. Leave **Dry run** ticked. The summary reads *"When a lead hasn't replied for 3 days on email: send a WhatsApp template."*
4. **Preview** shows how many conversations match right now (0 on a fresh install; step 3 makes some).
5. **Save**, then **Switch on**.

## 3. Make leads that didn't reply

The quickest way is a campaign from Phase 3:
- send one (see [phase-3-demo.md](phase-3-demo.md)) to a few textile leads;
- make one of those contacts opted in for WhatsApp (lead page → contact → WhatsApp opt-in);
- then age the messages so they are 4 days old. For a demo only, against the dev database:

```powershell
docker compose --env-file .env -f infra/docker-compose.yml exec postgres psql -U leadpilot -d leadpilot -c "UPDATE conversations SET last_outbound_at = now() - interval '4 days' WHERE channel = 'email' AND last_inbound_at IS NULL;"
```

## 4. Watch it fire

1. Automation → **Check now** (otherwise the sweep runs every 15 minutes).
2. **Run log**:
   - the opted-in contact: *Dry run: Would send WhatsApp template "WhatsApp follow-up"…*;
   - contacts without a WhatsApp opt-in: *Skipped: No WhatsApp opt-in*.
3. Edit the rule, untick **Dry run**, save. The runs above won't fire again (one per message we sent), so repeat step 3 on another lead and **Check now**:
   - the run is *Done*;
   - the lead's conversations show a WhatsApp conversation with the template, sent by the mock provider;
   - the audit log has an `automation.send_template` row.
   - If it's outside 9:00–18:00 on a working day in the lead's country (or outside the campaign's send window), the run stays *Queued: Waiting for send hours* and goes out when the window opens.
4. **Check now** again: nothing new. Each message we sent fires the rule once.
5. Make a second rule that also sends to the same contact. Its run is skipped with *"Already sent an automated message to this contact in the last 24 hours"*.

## 5. Safety switches

- Automation → **Settings** → **Pause automation**. A red banner appears; **Check now** creates nothing. Resume.
- Run log → filter *Failed*: dead letters (none, unless something broke) can be retried or dismissed.

## 6. Analytics

**Analytics** → **7 days**:
- KPI tiles; the email and WhatsApp panels with counts behind every rate;
- the funnel from new leads to won;
- the CRO agent's escalations and cost;
- the automation panel with the skip reasons you just saw (*No WhatsApp opt-in*).

Then:
- filter by **Industry** or **Channel**;
- **Show as table** under *Day by day*;
- reply to one of the demo emails from Mailpit (or use the WhatsApp simulator, see [phase-4-demo.md](phase-4-demo.md)). Within a minute the reply rates and *Replied* in the funnel go up.

## 7. Who can do what

- **viewer@leadpilot.local** sees rules, the run log and analytics, but can't change anything.
- **sales.textile@leadpilot.local** has no Analytics in the menu; `/analytics` says *You don't have access*.

## Automated checks

```powershell
pnpm --filter @leadpilot/api test
pnpm --filter @leadpilot/api test:e2e:prepare
pnpm --filter @leadpilot/api test:e2e
pnpm --filter @leadpilot/api demo:reset
pnpm --filter @leadpilot/web test:e2e
```

- `apps/api/test/automation.e2e-spec.ts` runs the acceptance rule end to end:
  - the opted-in contact gets the template, the other is skipped as "No WhatsApp opt-in";
  - the rule never fires twice;
  - the 24-hour limit, event rules, dry run, the kill switch, dead letters, and analytics with RBAC.
- `apps/web/e2e/automation.spec.ts` builds the rule in the console and reads the dashboards.
