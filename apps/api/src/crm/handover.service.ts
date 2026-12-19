import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Conversation, CrmLead, Qualification } from '@prisma/client';
import { DEFAULT_WEIGHTS, WEIGHT_KEYS, type PlaybookWeights } from '@leadpilot/shared';
import { getEnv } from '../config/env';
import { toQualificationItem } from '../cro/qualification';
import { ChannelsService } from '../messaging/channels.service';
import type { EmailProvider } from '../messaging/providers/email.provider';
import { EMAIL_PROVIDER } from '../messaging/tokens';
import { NotificationsService } from '../notifications/notifications.service';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { AutomationOutbox } from '../automation/outbox';
import { CrmPushService } from './crm-push.service';

const LABELS: Record<string, string> = {
  interest: 'Interest',
  industry_fit: 'Industry fit',
  intent: 'Need',
  timeline: 'Timeline',
  budget: 'Budget',
  decision_maker: 'Decision-maker',
};

/**
 * Brief 6.4 handover: a CRM lead, round-robin assignment within the industry's staff
 * group, a bell notification and an email to the assignee, and a push to the external CRM.
 */
@Injectable()
export class HandoverService {
  private readonly logger = new Logger(HandoverService.name);

  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(EMAIL_PROVIDER) private readonly email: EmailProvider,
    private readonly channels: ChannelsService,
    private readonly notifications: NotificationsService,
    private readonly push: CrmPushService,
    private readonly outbox: AutomationOutbox,
  ) {}

  /**
   * The next staff member for this industry: the group's cursor moves one step per lead,
   * atomically, so two handovers at once go to different people. Only active users whose
   * role can see qualified leads count.
   */
  async nextAssignee(industryId: string | null): Promise<{ id: string; name: string; email: string } | null> {
    if (!industryId) return null;
    const group = await this.prisma.group.findFirst({ where: { industryId }, orderBy: { name: 'asc' } });
    if (!group) return null;
    const members = await this.prisma.user.findMany({
      where: {
        status: 'active',
        deletedAt: null,
        groups: { some: { groupId: group.id } },
        role: { permissions: { some: { permission: { key: 'crm:read' } } } },
      },
      select: { id: true, name: true, email: true },
      orderBy: { id: 'asc' },
    });
    if (!members.length) return null;
    const [row] = await this.prisma.$queryRaw<{ rr_cursor: number }[]>`
      UPDATE groups SET rr_cursor = rr_cursor + 1, updated_at = now() WHERE id = ${group.id}::uuid RETURNING rr_cursor`;
    const cursor = (row?.rr_cursor ?? 1) - 1;
    return members[cursor % members.length]!;
  }

  async handover(conversation: Conversation, qualification: Qualification, summary: string): Promise<CrmLead> {
    const contact = await this.prisma.contact.findUniqueOrThrow({ where: { id: conversation.contactId }, include: { company: { include: { industry: true } } } });
    const company = contact.company;

    // One open lead per contact: a second handover updates it instead of creating another.
    const open = await this.prisma.crmLead.findFirst({ where: { contactId: contact.id, stage: { notIn: ['won', 'lost'] } }, orderBy: { createdAt: 'desc' } });
    let lead: CrmLead;
    let assignee: { id: string; name: string; email: string } | null = null;
    if (open) {
      lead = await this.prisma.crmLead.update({
        where: { id: open.id },
        data: { qualificationId: qualification.id, handoverSummary: summary || open.handoverSummary, conversationId: conversation.id },
      });
    } else {
      assignee = await this.nextAssignee(company.industryId);
      lead = await this.prisma.crmLead.create({
        data: {
          companyId: company.id,
          contactId: contact.id,
          qualificationId: qualification.id,
          conversationId: conversation.id,
          handoverSummary: summary || null,
          assignedToId: assignee?.id ?? null,
          assignedAt: assignee ? new Date() : null,
        },
      });
    }

    await this.prisma.conversation.update({
      where: { id: conversation.id },
      data: {
        status: 'handed_over',
        assignedAgent: 'user',
        assignedUserId: lead.assignedToId ?? conversation.assignedUserId,
        aiDraft: null,
      },
    });
    await this.prisma.company.updateMany({ where: { id: company.id, status: { in: ['new', 'active', 'contacted', 'review'] } }, data: { status: 'qualified' } });

    if (!open) {
      if (assignee) await this.notifyAssignee(lead, assignee, company.name, qualification, summary);
      else {
        await this.notifications.notifyPermission('crm:assign', {
          type: 'lead_unassigned',
          title: `Qualified lead needs an owner: ${company.name}`,
          body: company.industry ? `No active staff in the ${company.industry.name} group.` : 'The lead has no industry, so no staff group.',
          link: `/qualified-leads/${lead.id}`,
        });
      }
    }
    if (!open) await this.outbox.emit('lead.qualified', { companyId: company.id, contactId: contact.id, conversationId: conversation.id, campaignId: conversation.campaignId });
    await this.push.push(lead.id);
    return lead;
  }

  /** Bell notification plus an email (through the normal email provider: Mailpit in dev). */
  async notifyAssignee(lead: CrmLead, user: { id: string; name: string; email: string }, companyName: string, q: Qualification | null, summary: string | null): Promise<void> {
    const link = `${getEnv().PUBLIC_BASE_URL}/qualified-leads/${lead.id}`;
    await this.prisma.notification.create({
      data: { userId: user.id, type: 'lead_assigned', title: `New qualified lead: ${companyName}`, body: summary?.slice(0, 300) ?? null, link: `/qualified-leads/${lead.id}` },
    });
    try {
      const settings = await this.channels.settings();
      const domain = settings.defaultDomainId ? await this.prisma.sendingDomain.findUnique({ where: { id: settings.defaultDomainId } }) : null;
      if (!domain) return;
      const croSettings = await this.prisma.croSettings.findUnique({ where: { id: 1 } });
      const weights = (croSettings?.weights as PlaybookWeights | undefined) ?? DEFAULT_WEIGHTS;
      const lines = [`Hi ${user.name},`, '', `${companyName} has been qualified and assigned to you.`, ''];
      if (summary) lines.push(summary, '');
      if (q) {
        const item = toQualificationItem(q, weights);
        lines.push(`Score: ${item.score}/100`);
        for (const k of WEIGHT_KEYS) lines.push(`  ${LABELS[k]}: ${item.breakdown[k].signal} (${item.breakdown[k].points}/${item.breakdown[k].max})`);
        lines.push('', `Why: ${item.rationale}`, '');
      }
      lines.push(`Open the lead: ${link}`);
      await this.email.send({
        from: `LeadPilot <${settings.fromLocalPart}@${domain.domain}>`,
        to: user.email,
        subject: `New qualified lead: ${companyName}`,
        text: lines.join('\n'),
        messageId: `<crm-${lead.id}-${Date.now()}@${domain.domain}>`,
        tags: { kind: 'staff_notification' },
      });
    } catch (err) {
      this.logger.warn(`Couldn't email the assignee: ${(err as Error).message}`);
    }
  }
}
