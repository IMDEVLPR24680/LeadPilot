import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import type { ConversationDetail } from '@leadpilot/shared';
import { ConversationsService, windowOpen } from '../messaging/conversations.service';
import { CroQueue } from '../messaging/cro.queue';
import { SendQueue } from '../messaging/send.queue';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import type { AuthUser } from '../rbac/decorators';

/** Human takeover and review-mode drafts (brief 6.4 / 6.6: "a human can take over from the CRO agent"). */
@Injectable()
export class ConversationAiService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly conversations: ConversationsService,
    private readonly sendQueue: SendQueue,
    private readonly croQueue: CroQueue,
  ) {}

  async takeover(user: AuthUser, id: string): Promise<ConversationDetail> {
    await this.conversations.detail(user, id);
    await this.prisma.conversation.update({ where: { id }, data: { assignedAgent: 'user', assignedUserId: user.id, aiDraft: null } });
    return this.conversations.detail(user, id);
  }

  /** The agent resumes; an unanswered message gets an answer straight away. */
  async handback(user: AuthUser, id: string): Promise<ConversationDetail> {
    const c = await this.conversations.detail(user, id);
    if (c.status === 'opted_out' || c.suppressed) throw new ConflictException({ code: 'CONTACT_SUPPRESSED', message: 'This contact opted out: the agent can’t message them' });
    const row = await this.prisma.conversation.update({
      where: { id },
      data: { assignedAgent: 'cro', status: 'open', escalationReason: null },
    });
    if (row.lastInboundAt && (!row.aiAnsweredThrough || row.aiAnsweredThrough < row.lastInboundAt) && c.messages.at(-1)?.direction === 'inbound') {
      await this.croQueue.schedule(id, row.lastInboundAt, 0);
    }
    return this.conversations.detail(user, id);
  }

  /** Sends the agent's draft, as is or edited. The agent stays on the conversation. */
  async sendDraft(user: AuthUser, id: string, text?: string): Promise<ConversationDetail> {
    const c = await this.conversations.detail(user, id);
    if (!c.draft?.reply) throw new ConflictException({ code: 'NO_DRAFT', message: 'There’s no AI draft to send' });
    if (c.suppressed) throw new ConflictException({ code: 'CONTACT_SUPPRESSED', message: 'This contact opted out or is on the suppression list' });
    if (c.channel === 'whatsapp' && !windowOpen({ waWindowExpiresAt: c.waWindowExpiresAt ? new Date(c.waWindowExpiresAt) : null })) {
      throw new ConflictException({ code: 'WA_WINDOW_CLOSED', message: 'The 24-hour window is closed: only an approved template can be sent' });
    }
    const body = (text ?? c.draft.reply).trim();
    if (!body) throw new BadRequestException({ code: 'EMPTY_REPLY', message: 'The reply is empty' });
    const unchanged = body === c.draft.reply.trim();
    const msg = await this.conversations.recordOutbound(id, { body, status: 'queued', aiGenerated: unchanged, sentById: user.id, qualificationId: c.draft.qualificationId });
    await this.prisma.conversation.update({ where: { id }, data: { aiDraft: null, ...(unchanged ? { aiDisclosed: true } : {}) } });
    await this.sendQueue.addMessage(msg.id);
    return this.conversations.detail(user, id);
  }

  async discardDraft(user: AuthUser, id: string): Promise<ConversationDetail> {
    await this.conversations.detail(user, id);
    await this.prisma.conversation.update({ where: { id }, data: { aiDraft: null } });
    return this.conversations.detail(user, id);
  }
}
