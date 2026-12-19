import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Conversation, Prisma } from '@prisma/client';
import { DEFAULT_WEIGHTS, WA_WINDOW_HOURS, type AiDraft, type ConversationDetail, type PlaybookWeights, type ConversationListItem, type ConversationReply, type MessageItem, type SendChannel } from '@leadpilot/shared';
import { PRISMA, BASE_PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import type { PrismaClient } from '@prisma/client';
import type { AuthUser } from '../rbac/decorators';
import { SuppressionService } from './suppression.service';
import { SendQueue } from './send.queue';
import { maskEmail, maskPhone } from './tracking';
import { toQualificationItem } from '../cro/qualification';

export function windowOpen(c: Pick<Conversation, 'waWindowExpiresAt'>, now = new Date()): boolean {
  return !!c.waWindowExpiresAt && c.waWindowExpiresAt.getTime() > now.getTime();
}

export function windowExpiry(receivedAt: Date): Date {
  return new Date(receivedAt.getTime() + WA_WINDOW_HOURS * 3600_000);
}

const listInclude = {
  contact: { select: { id: true, name: true, email: true, phoneE164: true, waOptInStatus: true, company: { select: { id: true, name: true } } } },
  messages: { orderBy: { createdAt: 'desc' }, take: 1, select: { body: true, direction: true, createdAt: true } },
  qualifications: { orderBy: { qualifiedAt: 'desc' }, take: 1 },
  assignedUser: { select: { id: true, name: true } },
} satisfies Prisma.ConversationInclude;

export function parseDraft(raw: string | null): AiDraft | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AiDraft;
  } catch {
    return null;
  }
}

@Injectable()
export class ConversationsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(BASE_PRISMA) private readonly base: PrismaClient,
    private readonly suppression: SuppressionService,
    private readonly queue: SendQueue,
  ) {}

  /** The contact's latest conversation on this channel, or a new one. */
  async findOrCreate(contactId: string, channel: SendChannel, extra: { campaignId?: string | null; subject?: string | null } = {}): Promise<Conversation> {
    const existing = await this.prisma.conversation.findFirst({ where: { contactId, channel }, orderBy: { updatedAt: 'desc' } });
    if (existing) {
      if ((extra.subject && !existing.subject) || (extra.campaignId && !existing.campaignId)) {
        return this.prisma.conversation.update({
          where: { id: existing.id },
          data: { subject: existing.subject ?? extra.subject ?? null, campaignId: existing.campaignId ?? extra.campaignId ?? null },
        });
      }
      return existing;
    }
    return this.prisma.conversation.create({ data: { contactId, channel, campaignId: extra.campaignId ?? null, subject: extra.subject ?? null } });
  }

  async recordOutbound(conversationId: string, m: { body: string; status: string; providerMsgId?: string | null; templateId?: string | null; campaignId?: string | null; sentById?: string | null; aiGenerated?: boolean; qualificationId?: string | null; automationRunId?: string | null }) {
    const msg = await this.prisma.message.create({
      data: {
        conversationId,
        direction: 'outbound',
        body: m.body,
        status: m.status,
        providerMsgId: m.providerMsgId ?? null,
        templateId: m.templateId ?? null,
        campaignId: m.campaignId ?? null,
        sentById: m.sentById ?? null,
        aiGenerated: m.aiGenerated ?? false,
        qualificationId: m.qualificationId ?? null,
        automationRunId: m.automationRunId ?? null,
      },
    });
    await this.prisma.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: msg.createdAt, lastOutboundAt: msg.createdAt } });
    return msg;
  }

  /** Inbound messages reopen a closed conversation and, on WhatsApp, open the 24-hour window. */
  async recordInbound(conversation: Conversation, m: { body: string; providerMsgId?: string | null; receivedAt: Date }) {
    const msg = await this.prisma.message.create({
      data: { conversationId: conversation.id, direction: 'inbound', body: m.body, status: 'received', providerMsgId: m.providerMsgId ?? null, createdAt: m.receivedAt },
    });
    await this.prisma.conversation.update({
      where: { id: conversation.id },
      data: {
        lastInboundAt: m.receivedAt,
        lastMessageAt: m.receivedAt,
        unansweredFollowups: 0,
        ...(conversation.channel === 'whatsapp' ? { waWindowExpiresAt: windowExpiry(m.receivedAt) } : {}),
        ...(conversation.status === 'closed' ? { status: 'open' } : {}),
      },
    });
    return msg;
  }

  // ── Inbox API ─────────────────────────────────────────────────────────────

  private async scope(user: AuthUser): Promise<Prisma.ConversationWhereInput> {
    const role = await this.base.role.findUnique({ where: { id: user.roleId }, select: { dataScope: true } });
    if (role?.dataScope === 'all') return {};
    if (role?.dataScope === 'group') {
      const groups = await this.base.userGroup.findMany({ where: { userId: user.id }, select: { group: { select: { industryId: true } } } });
      const ids = groups.map((g) => g.group.industryId).filter((x): x is string => !!x);
      return { OR: [{ assignedUserId: user.id }, { contact: { company: { industryId: { in: ids } } } }] };
    }
    return { assignedUserId: user.id };
  }

  private listItem(c: Prisma.ConversationGetPayload<{ include: typeof listInclude }>): ConversationListItem {
    const last = c.messages[0];
    const address = c.channel === 'email' ? c.contact.email : c.contact.phoneE164;
    return {
      id: c.id,
      channel: c.channel as SendChannel,
      status: c.status,
      contact: { id: c.contact.id, name: c.contact.name, address },
      company: c.contact.company,
      subject: c.subject,
      lastMessage: last ? { body: last.body.slice(0, 200), direction: last.direction, createdAt: last.createdAt.toISOString() } : null,
      lastInboundAt: c.lastInboundAt?.toISOString() ?? null,
      waWindowExpiresAt: c.waWindowExpiresAt?.toISOString() ?? null,
      assignedAgent: c.assignedAgent === 'cro' ? 'cro' : 'user',
      assignedUser: c.assignedUser,
      escalationReason: c.escalationReason,
      score: c.qualifications[0]?.score ?? null,
      hasDraft: !!c.aiDraft,
    };
  }

  async list(user: AuthUser, q: { page: number; pageSize: number; channel?: SendChannel; status?: string; search?: string; drafts?: 'true' | 'false' }) {
    const where: Prisma.ConversationWhereInput = {
      AND: [
        await this.scope(user),
        q.channel ? { channel: q.channel } : {},
        q.status ? { status: q.status as Conversation['status'] } : {},
        q.drafts === 'true' ? { aiDraft: { not: null } } : {},
        q.search ? { contact: { company: { name: { contains: q.search, mode: 'insensitive' } } } } : {},
        // Only conversations with at least one message.
        { lastMessageAt: { not: null } },
      ],
    };
    const [rows, total] = await Promise.all([
      this.prisma.conversation.findMany({ where, include: listInclude, orderBy: { lastMessageAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.conversation.count({ where }),
    ]);
    return { items: rows.map((r) => this.listItem(r)), total, page: q.page, pageSize: q.pageSize };
  }

  async detail(user: AuthUser, id: string): Promise<ConversationDetail> {
    const c = await this.prisma.conversation.findFirst({ where: { AND: [await this.scope(user), { id }] }, include: listInclude });
    if (!c) throw new NotFoundException({ code: 'CONVERSATION_NOT_FOUND', message: 'Conversation not found' });
    const messages = await this.prisma.message.findMany({
      where: { conversationId: id },
      orderBy: { createdAt: 'asc' },
      take: 500,
      include: { template: { select: { id: true, name: true } }, campaign: { select: { id: true, name: true } } },
    });
    const senders = await this.base.user.findMany({
      where: { id: { in: messages.map((m) => m.sentById).filter((x): x is string => !!x) } },
      select: { id: true, name: true },
    });
    const items: MessageItem[] = messages.map((m) => ({
      id: m.id,
      direction: m.direction,
      body: m.body,
      status: m.status,
      error: m.error,
      aiGenerated: m.aiGenerated,
      template: m.template,
      campaign: m.campaign,
      sentBy: senders.find((s) => s.id === m.sentById) ?? null,
      createdAt: m.createdAt.toISOString(),
    }));
    const settings = await this.prisma.croSettings.findUnique({ where: { id: 1 }, select: { weights: true } });
    const weights = (settings?.weights as PlaybookWeights | undefined) ?? DEFAULT_WEIGHTS;
    const lead = await this.prisma.crmLead.findFirst({ where: { conversationId: id }, select: { id: true }, orderBy: { createdAt: 'desc' } });
    return {
      ...this.listItem(c),
      messages: items,
      suppressed: await this.suppression.isContactSuppressed(c.contact),
      waOptInStatus: c.contact.waOptInStatus,
      draft: parseDraft(c.aiDraft),
      qualification: c.qualifications[0] ? toQualificationItem(c.qualifications[0], weights) : null,
      crmLeadId: lead?.id ?? null,
    };
  }

  /** A staff member's reply. It goes through the send queue, which re-checks suppression and the window. */
  async reply(user: AuthUser, id: string, input: ConversationReply) {
    const c = await this.detail(user, id);
    if (c.suppressed) throw new ConflictException({ code: 'CONTACT_SUPPRESSED', message: 'This contact opted out or is on the suppression list' });
    let templateId: string | null = null;
    let body = input.text ?? '';
    if (c.channel === 'whatsapp') {
      if (input.text && !windowOpen({ waWindowExpiresAt: c.waWindowExpiresAt ? new Date(c.waWindowExpiresAt) : null })) {
        throw new ConflictException({ code: 'WA_WINDOW_CLOSED', message: 'The 24-hour window is closed: only an approved template can be sent' });
      }
      if (input.templateId) {
        if (c.waOptInStatus !== 'opted_in') throw new ConflictException({ code: 'WA_NO_OPT_IN', message: 'This contact hasn’t opted in to WhatsApp messages' });
        const t = await this.prisma.template.findUnique({ where: { id: input.templateId } });
        if (!t || t.channel !== 'whatsapp' || t.waStatus !== 'approved' || !t.active) {
          throw new BadRequestException({ code: 'TEMPLATE_NOT_APPROVED', message: 'Choose an approved WhatsApp template' });
        }
        templateId = t.id;
        body = `[template: ${t.name}]`;
      }
    } else if (input.templateId) {
      throw new BadRequestException({ code: 'EMAIL_REPLY_TEXT', message: 'Email replies are plain text' });
    }
    const msg = await this.recordOutbound(id, { body, status: 'queued', templateId, sentById: user.id });
    // A person replying takes the conversation over from the agent.
    await this.prisma.conversation.update({ where: { id }, data: { assignedAgent: 'user', assignedUserId: user.id, aiDraft: null } });
    await this.queue.addMessage(msg.id);
    return { id: msg.id, status: 'queued' };
  }

  /** Masked address for public pages. */
  static mask(address: string): string {
    return address.includes('@') ? maskEmail(address) : maskPhone(address);
  }
}
