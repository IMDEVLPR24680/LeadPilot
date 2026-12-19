import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { CroSettings, KnowledgeItem } from '@prisma/client';
import {
  DEFAULT_ESCALATION_WORDS,
  DEFAULT_WEIGHTS,
  type CroSettingsInput,
  type CroSettingsItem,
  type CroTurnResult,
  type KnowledgeItemDto,
  type KnowledgeItemInput,
  type PlaybookWeights,
} from '@leadpilot/shared';
import type { z } from 'zod';
import type { croTestSchema } from '@leadpilot/shared';
import { ChannelsService } from '../messaging/channels.service';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import type { AuthUser } from '../rbac/decorators';
import { AgentClient } from './agent-client';
import { think } from './brain';
import { emailSignature, findEscalationWord, withDisclosure } from './guardrails';

const KNOWLEDGE_LABEL: Record<string, string> = { service: 'Service', faq: 'FAQ', price_range: 'Approved price range', link: 'Link' };

export function knowledgeText(items: Pick<KnowledgeItem, 'type' | 'title' | 'body'>[]): string {
  return items.map((k) => `[${KNOWLEDGE_LABEL[k.type]}] ${k.title}: ${k.body}`).join('\n');
}

export function startOfUtcDay(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** CRO agent settings, the knowledge base and the console's test conversation. */
@Injectable()
export class CroService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly client: AgentClient,
    private readonly channels: ChannelsService,
  ) {}

  async settings(): Promise<CroSettings> {
    const row = await this.prisma.croSettings.findUnique({ where: { id: 1 } });
    return row ?? this.prisma.croSettings.create({ data: { id: 1, weights: DEFAULT_WEIGHTS, escalationWords: [...DEFAULT_ESCALATION_WORDS] } });
  }

  weightsOf(s: CroSettings): PlaybookWeights {
    return { ...DEFAULT_WEIGHTS, ...((s.weights as Partial<PlaybookWeights> | null) ?? {}) };
  }

  async spentToday(): Promise<number> {
    const r = await this.prisma.qualification.aggregate({ where: { qualifiedAt: { gte: startOfUtcDay() } }, _sum: { costUsd: true } });
    return Number(r._sum.costUsd ?? 0);
  }

  async settingsItem(): Promise<CroSettingsItem> {
    const s = await this.settings();
    const [health, latest, approvedKnowledge] = await Promise.all([
      this.client.health(),
      this.prisma.qualification.findFirst({ where: { model: { not: null } }, orderBy: { qualifiedAt: 'desc' }, select: { model: true } }),
      this.prisma.knowledgeItem.count({ where: { approved: true, active: true } }),
    ]);
    return {
      agentName: s.agentName,
      serviceSummary: s.serviceSummary,
      emailMode: s.emailMode,
      whatsappMode: s.whatsappMode,
      replyDelaySeconds: s.replyDelaySeconds,
      dailyBudgetUsd: Number(s.dailyBudgetUsd),
      handoverThreshold: s.handoverThreshold,
      weights: this.weightsOf(s),
      escalationWords: s.escalationWords,
      maxAiTurns: s.maxAiTurns,
      llmProvider: health?.llm_provider ?? 'unreachable',
      model: latest?.model ?? '—',
      spentTodayUsd: await this.spentToday(),
      approvedKnowledge,
    };
  }

  async updateSettings(input: CroSettingsInput): Promise<CroSettingsItem> {
    await this.settings();
    await this.prisma.croSettings.update({
      where: { id: 1 },
      data: { ...input, escalationWords: [...new Set(input.escalationWords.map((w) => w.trim().toLowerCase()).filter(Boolean))] },
    });
    return this.settingsItem();
  }

  // ── Knowledge base ───────────────────────────────────────────────────────

  private dto(k: KnowledgeItem & { industry: { id: string; name: string } | null; approvedBy: { id: string; name: string } | null }): KnowledgeItemDto {
    return {
      id: k.id,
      type: k.type,
      title: k.title,
      body: k.body,
      industry: k.industry,
      approved: k.approved,
      approvedBy: k.approvedBy,
      approvedAt: k.approvedAt?.toISOString() ?? null,
      active: k.active,
      updatedAt: k.updatedAt.toISOString(),
    };
  }

  private readonly kInclude = { industry: { select: { id: true, name: true } }, approvedBy: { select: { id: true, name: true } } } as const;

  async knowledge(): Promise<KnowledgeItemDto[]> {
    const rows = await this.prisma.knowledgeItem.findMany({ include: this.kInclude, orderBy: [{ type: 'asc' }, { title: 'asc' }] });
    return rows.map((r) => this.dto(r));
  }

  async createKnowledge(input: KnowledgeItemInput): Promise<KnowledgeItemDto> {
    const row = await this.prisma.knowledgeItem.create({
      data: { type: input.type, title: input.title, body: input.body, industryId: input.industryId ?? null, active: input.active ?? true },
      include: this.kInclude,
    });
    return this.dto(row);
  }

  /** Changing what an item says needs approving again. */
  async updateKnowledge(id: string, input: Partial<KnowledgeItemInput>): Promise<KnowledgeItemDto> {
    const before = await this.prisma.knowledgeItem.findUnique({ where: { id } });
    if (!before) throw new NotFoundException({ code: 'KNOWLEDGE_NOT_FOUND', message: 'Knowledge item not found' });
    const contentChanged = (input.title !== undefined && input.title !== before.title) || (input.body !== undefined && input.body !== before.body) || (input.type !== undefined && input.type !== before.type);
    const row = await this.prisma.knowledgeItem.update({
      where: { id },
      data: { ...input, ...(contentChanged ? { approved: false, approvedById: null, approvedAt: null } : {}) },
      include: this.kInclude,
    });
    return this.dto(row);
  }

  async approveKnowledge(user: AuthUser, id: string, approved: boolean): Promise<KnowledgeItemDto> {
    const row = await this.prisma.knowledgeItem.update({
      where: { id },
      data: approved ? { approved: true, approvedById: user.id, approvedAt: new Date() } : { approved: false, approvedById: null, approvedAt: null },
      include: this.kInclude,
    });
    return this.dto(row);
  }

  async removeKnowledge(id: string): Promise<void> {
    await this.prisma.knowledgeItem.delete({ where: { id } });
  }

  /** What the agent may use for a lead in this industry: approved, active, general or that industry. */
  async knowledgeFor(industryId: string | null) {
    return this.prisma.knowledgeItem.findMany({
      where: { approved: true, active: true, OR: [{ industryId: null }, ...(industryId ? [{ industryId }] : [])] },
      orderBy: [{ type: 'asc' }, { title: 'asc' }],
      select: { type: true, title: true, body: true },
    });
  }

  // ── Test conversation (nothing stored, nothing sent) ─────────────────────

  async test(input: z.infer<typeof croTestSchema>): Promise<CroTurnResult> {
    const s = await this.settings();
    const weights = this.weightsOf(s);
    const sending = await this.channels.settings();
    const industry = input.industryId ? await this.prisma.industry.findUnique({ where: { id: input.industryId } }) : null;
    const knowledge = await this.knowledgeFor(industry?.id ?? null);
    const kbText = knowledgeText(knowledge);
    const lastInbound = [...input.messages].reverse().find((m) => m.direction === 'inbound');
    const word = lastInbound ? findEscalationWord(lastInbound.body, s.escalationWords) : null;
    const empty = { reply: null, score: 0, breakdown: {} as CroTurnResult['breakdown'], qualification: null, handoverSummary: '', model: '—', costUsd: 0 };
    if (word) return { ...empty, action: 'escalate', guardrail: `Mentions “${word}”: a person answers this, the AI isn’t asked` };
    const firstReply = !input.messages.some((m) => m.direction === 'outbound');
    const thought = await think(
      this.client,
      {
        agent_name: s.agentName,
        company_name: sending.companyName,
        service_summary: s.serviceSummary,
        contact_name: 'Test prospect',
        lead_company: 'Test Company',
        industry: industry?.name ?? null,
        city: 'Karachi',
        country: 'PK',
        channel: input.channel,
        campaign_name: null,
        campaign_message: null,
        knowledge,
        weights,
        handover_threshold: s.handoverThreshold,
        disclose_ai: firstReply,
        history: input.messages.map((m) => ({ ...m, ai_generated: m.direction === 'outbound' })),
      },
      input.channel,
      kbText,
      weights,
      s.handoverThreshold,
    );
    // Exactly what the runner would send.
    let reply = thought.reply;
    if (reply && firstReply) reply = withDisclosure(reply, s.agentName, sending.companyName);
    if (reply && input.channel === 'email') reply = emailSignature(reply, s.agentName, sending.companyName);
    return {
      reply,
      action: thought.action,
      score: thought.score,
      breakdown: thought.breakdown,
      qualification: thought.response.output.qualification,
      handoverSummary: thought.response.output.handover_summary,
      guardrail: thought.guardrail,
      model: thought.response.model,
      costUsd: thought.costUsd,
    };
  }
}
