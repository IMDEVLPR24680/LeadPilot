import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { Conversation } from '@prisma/client';
import { Worker } from 'bullmq';
import Redis from 'ioredis';
import type { AiDraft, SendChannel } from '@leadpilot/shared';
import { getEnv } from '../config/env';
import { HandoverService } from '../crm/handover.service';
import { CrmPushService } from '../crm/crm-push.service';
import { ChannelsService } from '../messaging/channels.service';
import { windowOpen, ConversationsService } from '../messaging/conversations.service';
import { CRO_JOB_OPTIONS, CRO_QUEUE, CroQueue, type CroJob } from '../messaging/cro.queue';
import { SendQueue, bullConnection } from '../messaging/send.queue';
import { SuppressionService } from '../messaging/suppression.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { REDIS } from '../redis/redis.module';
import { AgentClient } from './agent-client';
import { think } from './brain';
import { CroService, knowledgeText } from './cro.service';
import { emailSignature, findEscalationWord, withDisclosure } from './guardrails';

export type TurnOutcome =
  | 'gone'
  | 'off'
  | 'not_agent'
  | 'suppressed'
  | 'already_answered'
  | 'busy'
  | 'escalated'
  | 'drafted'
  | 'sent'
  | 'handed_over'
  | 'opted_out'
  | 'closed';

const OPT_OUT_CONFIRMATION = "Sorry for the bother. We've removed you and won't contact you again.";

/**
 * Runs the CRO agent on a conversation (brief 6.4). The checks before the model, the call,
 * the checks after it (brain.ts), then the action: send or draft the reply, escalate,
 * hand over, close or opt out. Every step is written to the database (and so audited).
 */
@Injectable()
export class CroRunnerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(CroRunnerService.name);
  private worker?: Worker<CroJob>;
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly cro: CroService,
    private readonly client: AgentClient,
    private readonly conversations: ConversationsService,
    private readonly suppression: SuppressionService,
    private readonly channels: ChannelsService,
    private readonly sendQueue: SendQueue,
    private readonly croQueue: CroQueue,
    private readonly handover: HandoverService,
    private readonly push: CrmPushService,
    private readonly notifications: NotificationsService,
  ) {}

  onApplicationBootstrap(): void {
    if (!getEnv().RUN_WORKERS) return;
    this.worker = new Worker<CroJob>(CRO_QUEUE, async (job) => void (await this.run(job.data.conversationId)), { connection: bullConnection(), concurrency: 2 });
    this.worker.on('failed', (job, err) => {
      if (job && job.attemptsMade >= (job.opts.attempts ?? CRO_JOB_OPTIONS.attempts ?? 1)) {
        void this.escalate(job.data.conversationId, `The AI service couldn't answer (${err.message.slice(0, 120)})`);
      }
    });
    // Failed pushes to the external CRM are retried every minute.
    this.timer = setInterval(() => void this.retryPushes(), 60_000);
    this.logger.log('CRO agent worker started');
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.worker?.close().catch(() => undefined);
  }

  private async retryPushes(): Promise<void> {
    try {
      if (await this.redis.set('lp:lock:crm-push', String(process.pid), 'PX', 55_000, 'NX')) await this.push.retryFailed();
    } catch (err) {
      this.logger.warn(`CRM push retry failed: ${(err as Error).message}`);
    }
  }

  /** One turn at a time per conversation, across workers. */
  async run(conversationId: string): Promise<TurnOutcome> {
    const key = `lp:lock:cro:${conversationId}`;
    if (!(await this.redis.set(key, String(process.pid), 'PX', 180_000, 'NX'))) {
      // Another worker is answering: try again shortly, so nothing new is missed.
      await this.croQueue.schedule(conversationId, new Date(), 20);
      return 'busy';
    }
    try {
      return await this.turn(conversationId);
    } finally {
      await this.redis.del(key);
    }
  }

  private async turn(conversationId: string): Promise<TurnOutcome> {
    const c = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        contact: { include: { company: { include: { industry: true } } } },
        campaign: { include: { template: { select: { body: true } } } },
      },
    });
    if (!c) return 'gone';
    const s = await this.cro.settings();
    const mode = c.channel === 'email' ? s.emailMode : s.whatsappMode;
    if (mode === 'off') return 'off';
    if (await this.suppression.isContactSuppressed(c.contact)) return 'suppressed';
    if (c.assignedAgent !== 'cro' || c.status !== 'open') return 'not_agent';
    if (!c.lastInboundAt || (c.aiAnsweredThrough && c.aiAnsweredThrough >= c.lastInboundAt)) return 'already_answered';
    const answeredThrough = c.lastInboundAt;

    const messages = await this.prisma.message.findMany({ where: { conversationId }, orderBy: { createdAt: 'desc' }, take: 30 });
    messages.reverse();
    const last = messages[messages.length - 1];
    // A person already answered (or the last message is ours): nothing to do.
    if (!last || last.direction === 'outbound') return 'already_answered';
    // Brief 6.4: stop after 3 unanswered follow-ups (follow-ups themselves come in Phase 5).
    if (c.unansweredFollowups >= 3) return 'not_agent';

    // ── Before the model ──
    if (c.aiTurns >= s.maxAiTurns) return this.escalate(conversationId, `Long conversation: ${c.aiTurns} AI replies already`);
    const lastOutboundIdx = messages.map((m) => m.direction).lastIndexOf('outbound');
    const fresh = messages.slice(lastOutboundIdx + 1).filter((m) => m.direction === 'inbound');
    for (const m of fresh) {
      const word = findEscalationWord(m.body, s.escalationWords);
      if (word) return this.escalate(conversationId, `Mentions “${word}”: needs a person`);
    }
    if ((await this.cro.spentToday()) >= Number(s.dailyBudgetUsd)) {
      if (await this.redis.set(`lp:cro:budget:${new Date().toISOString().slice(0, 10)}`, '1', 'EX', 90_000, 'NX')) {
        await this.notifications.notifyPermission('cro:manage', {
          type: 'cro_budget',
          title: 'CRO agent paused: daily AI budget reached',
          body: 'Conversations are being escalated to staff until tomorrow (UTC), or raise the budget.',
          link: '/cro',
        });
      }
      return this.escalate(conversationId, 'Daily AI budget reached');
    }
    if (c.channel === 'whatsapp' && !windowOpen(c)) return this.escalate(conversationId, '24-hour WhatsApp window closed before the agent answered');

    // ── The model, and the checks after it ──
    const company = c.contact.company;
    const sending = await this.channels.settings();
    const knowledge = await this.cro.knowledgeFor(company.industryId);
    const weights = this.cro.weightsOf(s);
    const thought = await think(
      this.client,
      {
        agent_name: s.agentName,
        company_name: sending.companyName,
        service_summary: s.serviceSummary,
        contact_name: c.contact.name,
        lead_company: company.name,
        industry: company.industry?.name ?? null,
        city: company.city,
        country: company.country,
        channel: c.channel as SendChannel,
        campaign_name: c.campaign?.name ?? null,
        campaign_message: c.campaign?.template?.body ?? null,
        knowledge,
        weights,
        handover_threshold: s.handoverThreshold,
        disclose_ai: !c.aiDisclosed,
        history: messages.map((m) => ({ direction: m.direction, body: m.body, ai_generated: m.aiGenerated })),
      },
      c.channel as SendChannel,
      knowledgeText(knowledge),
      weights,
      s.handoverThreshold,
    );
    const out = thought.response.output;
    const q = await this.prisma.qualification.create({
      data: {
        conversationId,
        score: thought.score,
        modelScore: out.qualification.score,
        interestLevel: out.qualification.interest_level,
        industryFit: out.qualification.industry_fit,
        intent: out.qualification.intent,
        need: out.qualification.need,
        budgetSignal: out.qualification.budget_signal,
        timelineSignal: out.qualification.timeline_signal,
        decisionMaker: out.qualification.decision_maker,
        explicitInterest: out.qualification.explicit_interest,
        rationale: out.qualification.rationale,
        action: thought.action,
        model: thought.response.model,
        inputTokens: thought.response.input_tokens,
        outputTokens: thought.response.output_tokens,
        costUsd: thought.costUsd,
      },
    });
    const updated = await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { aiTurns: { increment: 1 }, aiAnsweredThrough: answeredThrough },
    });

    // ── The action ──
    let reply = thought.reply;
    if (reply && !c.aiDisclosed) reply = withDisclosure(reply, s.agentName, sending.companyName);
    if (reply && c.channel === 'email') reply = emailSignature(reply, s.agentName, sending.companyName);
    const deliver = async (): Promise<'sent' | 'drafted' | null> => {
      if (!reply) return null;
      if (mode === 'autopilot') {
        await this.sendAi(updated, reply, q.id);
        return 'sent';
      }
      const draft: AiDraft = { reply, action: thought.action, score: thought.score, guardrail: thought.guardrail, qualificationId: q.id, createdAt: new Date().toISOString() };
      await this.prisma.conversation.update({ where: { id: conversationId }, data: { aiDraft: JSON.stringify(draft) } });
      return 'drafted';
    };

    let outcome: TurnOutcome;
    switch (thought.action) {
      case 'opt_out': {
        // Opt-outs act at once, in review mode too.
        await this.suppression.suppressContact(c.contactId, 'unsubscribe', 'CRO agent');
        await this.sendAi(updated, c.channel === 'email' ? emailSignature(thought.reply ?? OPT_OUT_CONFIRMATION, s.agentName, sending.companyName) : (thought.reply ?? OPT_OUT_CONFIRMATION), q.id, true);
        outcome = 'opted_out';
        break;
      }
      case 'handover':
        await this.handover.handover(updated, q, out.handover_summary);
        await deliver();
        outcome = 'handed_over';
        break;
      case 'escalate':
        await deliver();
        outcome = await this.escalate(conversationId, thought.guardrail ?? (out.handover_summary || out.qualification.rationale || 'The agent asked for a person'));
        break;
      case 'close':
        await deliver();
        await this.prisma.conversation.update({ where: { id: conversationId }, data: { status: 'closed' } });
        outcome = 'closed';
        break;
      default:
        outcome = (await deliver()) ?? 'drafted';
    }

    // A message that arrived while the agent was thinking gets its own turn.
    const after = await this.prisma.conversation.findUnique({ where: { id: conversationId }, select: { lastInboundAt: true, status: true, assignedAgent: true } });
    if (after?.lastInboundAt && after.lastInboundAt > answeredThrough && after.status === 'open' && after.assignedAgent === 'cro') {
      await this.croQueue.schedule(conversationId, after.lastInboundAt, 5);
    }
    return outcome;
  }

  /** Queues an AI message through the normal send path (which re-checks suppression and the window). */
  private async sendAi(c: Conversation, body: string, qualificationId: string, allowSuppressed = false): Promise<void> {
    const msg = await this.conversations.recordOutbound(c.id, { body, status: 'queued', aiGenerated: true, qualificationId });
    await this.prisma.conversation.update({ where: { id: c.id }, data: { aiDisclosed: true } });
    await this.sendQueue.addMessage(msg.id, allowSuppressed);
  }

  /** Stops the agent and asks a person: the assignee if there is one, else everyone who can take over. */
  async escalate(conversationId: string, reason: string): Promise<'escalated'> {
    const c = await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { status: 'escalated', escalationReason: reason.slice(0, 500) },
      include: { contact: { select: { company: { select: { name: true } } } } },
    });
    const n = { type: 'conversation_escalated', title: `Needs a person: ${c.contact.company.name}`, body: reason.slice(0, 300), link: `/conversations?id=${c.id}` };
    if (c.assignedUserId) await this.prisma.notification.create({ data: { userId: c.assignedUserId, ...n } });
    else await this.notifications.notifyPermission('conversations:takeover', n);
    return 'escalated';
  }
}
