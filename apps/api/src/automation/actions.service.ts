import { Inject, Injectable } from '@nestjs/common';
import type { AutomationRun } from '@prisma/client';
import type { AutomationAction, SendWindow } from '@leadpilot/shared';
import { getEnv } from '../config/env';
import { ChannelsService } from '../messaging/channels.service';
import { ComposerService } from '../messaging/composer.service';
import { consentBlocks, consentMode } from '../messaging/consent';
import { ConversationsService } from '../messaging/conversations.service';
import type { EmailProvider } from '../messaging/providers/email.provider';
import { renderSubject, renderText } from '../messaging/render';
import { SendQueue } from '../messaging/send.queue';
import { SuppressionService } from '../messaging/suppression.service';
import { EMAIL_PROVIDER } from '../messaging/tokens';
import { NotificationsService } from '../notifications/notifications.service';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import type { PermissionKey } from '@leadpilot/shared';
import { AppSettingsService } from './app-settings.service';
import type { Subject } from './facts';
import { AUTOMATED_PER_CONTACT_HOURS, MAX_UNANSWERED_FOLLOWUPS, defaultSendHours, msUntilWindow } from './rules';

export interface ActionResult {
  result: 'done' | 'skipped' | 'dry_run';
  note: string;
}

/** Thrown when a message must wait for send hours or a cap: the run is re-queued, not failed. */
export class WaitError extends Error {
  constructor(
    readonly delayMs: number,
    reason: string,
  ) {
    super(reason);
  }
}

const skip = (note: string): ActionResult => ({ result: 'skipped', note });
const done = (note: string): ActionResult => ({ result: 'done', note });

/**
 * What a rule can do (plan §2.3). Messages go through the Phase 3 send path, so the send
 * worker checks suppression, the WhatsApp window and DRY_RUN again before anything leaves.
 */
@Injectable()
export class AutomationActions {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(EMAIL_PROVIDER) private readonly email: EmailProvider,
    private readonly conversations: ConversationsService,
    private readonly suppression: SuppressionService,
    private readonly channels: ChannelsService,
    private readonly composer: ComposerService,
    private readonly sendQueue: SendQueue,
    private readonly notifications: NotificationsService,
    private readonly settings: AppSettingsService,
  ) {}

  async run(action: AutomationAction, ctx: { run: AutomationRun; ruleName: string; subject: Subject; dryRun: boolean; now?: Date }): Promise<ActionResult> {
    switch (action.type) {
      case 'send_template':
        return this.sendTemplate(action, ctx);
      case 'assign':
        return this.assign(action, ctx);
      case 'tag':
        return this.tag(action, ctx);
      case 'pause_campaign':
        return this.pauseCampaign(action, ctx);
      case 'notify':
        return this.notify(action, ctx);
      case 'set_handler':
        return this.setHandler(action, ctx);
    }
  }

  // ── Send a template ──────────────────────────────────────────────────────

  private async sendTemplate(
    action: Extract<AutomationAction, { type: 'send_template' }>,
    ctx: { run: AutomationRun; subject: Subject; dryRun: boolean; now?: Date },
  ): Promise<ActionResult> {
    const now = ctx.now ?? new Date();
    const { subject } = ctx;
    if (!subject.contactId) return skip('No contact to message');
    const contact = await this.prisma.contact.findUnique({ where: { id: subject.contactId }, include: { company: { include: { industry: { select: { name: true } } } } } });
    if (!contact) return skip('No contact to message');
    const channel = action.channel;
    const address = channel === 'email' ? contact.email : contact.phoneE164;
    if (!address) return skip(channel === 'email' ? 'No email address' : 'No phone number');
    if (await this.suppression.isContactSuppressed(contact)) return skip('On the suppression list');

    // Consent: WhatsApp always needs an opt-in (decision 1.1: skip, never send without one).
    const block = consentBlocks({
      channel,
      mode: consentMode(await this.channels.consentRules(), contact.company.country, channel),
      optInStatus: contact.optInStatus,
      waOptInStatus: contact.waOptInStatus,
    });
    if (block) return skip(block === 'No WhatsApp opt-in' ? 'No WhatsApp opt-in' : block);

    const template = await this.prisma.template.findUnique({ where: { id: action.templateId } });
    if (!template || !template.active || template.channel !== channel) return skip('The template is missing, inactive or for another channel');
    if (channel === 'whatsapp' && template.waStatus !== 'approved') return skip('The WhatsApp template isn’t approved by Meta');

    // Decision 1.2: one automated message per contact per 24 hours, across rules.
    const since = new Date(now.getTime() - AUTOMATED_PER_CONTACT_HOURS * 3600_000);
    const recent = await this.prisma.message.count({
      where: { automationRunId: { not: null, notIn: [ctx.run.id] }, createdAt: { gte: since }, conversation: { contactId: contact.id } },
    });
    if (recent > 0) return skip(`Already sent an automated message to this contact in the last ${AUTOMATED_PER_CONTACT_HOURS} hours`);

    const existing = await this.prisma.conversation.findFirst({ where: { contactId: contact.id, channel }, orderBy: { updatedAt: 'desc' } });
    if (existing?.status === 'opted_out') return skip('The contact opted out');
    if ((existing?.unansweredFollowups ?? 0) >= MAX_UNANSWERED_FOLLOWUPS) return skip(`${MAX_UNANSWERED_FOLLOWUPS} follow-ups already sent without a reply`);

    // Send hours: the campaign's window, else business hours in the contact's country.
    const app = await this.settings.get();
    const campaign = subject.campaignId ? await this.prisma.campaign.findUnique({ where: { id: subject.campaignId } }) : null;
    const hours = campaign?.sendWindow
      ? { window: campaign.sendWindow as SendWindow, timezone: campaign.timezone }
      : defaultSendHours(contact.company.country, app.timeZone);
    const wait = msUntilWindow(hours.window, hours.timezone, now);
    if (wait > 0 && !ctx.dryRun) throw new WaitError(wait, 'Waiting for send hours');

    // Caps shared with campaigns on the same domain / number.
    const capWait = await this.capWait(channel, now);
    if (capWait && !ctx.dryRun) throw new WaitError(capWait, 'Hourly or daily sending cap reached');

    if (ctx.dryRun) return { result: 'dry_run', note: `Would send ${channel === 'email' ? 'email' : 'WhatsApp'} template “${template.name}” to ${contact.name ?? 'the contact'}` };

    const settings = await this.channels.settings();
    const vars = this.composer.vars({ contact, company: contact.company }, settings);
    const conv = await this.conversations.findOrCreate(contact.id, channel, {
      campaignId: subject.campaignId,
      subject: channel === 'email' ? renderSubject(template.subject ?? `A note from ${settings.companyName}`, vars) : null,
    });
    const body = channel === 'email' ? renderText(template.body, vars) : `[template: ${template.name}]`;
    const msg = await this.conversations.recordOutbound(conv.id, { body, status: 'queued', templateId: template.id, campaignId: subject.campaignId, automationRunId: ctx.run.id });
    await this.prisma.conversation.update({ where: { id: conv.id }, data: { unansweredFollowups: { increment: 1 } } });
    await this.sendQueue.addMessage(msg.id);
    return done(`Queued ${channel === 'email' ? 'email' : 'WhatsApp'} template “${template.name}”`);
  }

  /** How long to wait if the default domain / number is at its cap (campaign sends + automated sends). */
  private async capWait(channel: 'email' | 'whatsapp', now: Date): Promise<number> {
    const settings = await this.channels.settings();
    const hourAgo = new Date(now.getTime() - 3600_000);
    const dayAgo = new Date(now.getTime() - 86_400_000);
    const count = async (since: Date) => {
      const [campaign, automated] = await Promise.all([
        this.prisma.campaignRecipient.count({ where: { campaign: { channel }, queuedAt: { gte: since } } }),
        this.prisma.message.count({ where: { automationRunId: { not: null }, createdAt: { gte: since }, conversation: { channel } } }),
      ]);
      return campaign + automated;
    };
    if (channel === 'email') {
      const domain = settings.defaultDomainId ? await this.prisma.sendingDomain.findUnique({ where: { id: settings.defaultDomainId } }) : null;
      if (!domain) return 0;
      if ((await count(hourAgo)) >= domain.hourlyCap) return 15 * 60_000;
      if ((await count(dayAgo)) >= domain.dailyCap) return 3 * 3600_000;
    } else {
      const number = settings.defaultWaNumberId ? await this.prisma.waNumber.findUnique({ where: { id: settings.defaultWaNumberId } }) : null;
      if (!number) return 0;
      if (number.status !== 'active') return 3600_000;
      if ((await count(hourAgo)) >= number.hourlyCap) return 15 * 60_000;
      if ((await count(dayAgo)) >= number.dailyCap) return 3 * 3600_000;
    }
    return 0;
  }

  // ── Assign ───────────────────────────────────────────────────────────────

  private async assign(action: Extract<AutomationAction, { type: 'assign' }>, ctx: { subject: Subject; dryRun: boolean }): Promise<ActionResult> {
    const { subject } = ctx;
    const lead = subject.companyId ? await this.prisma.crmLead.findFirst({ where: { companyId: subject.companyId, stage: { notIn: ['won', 'lost'] } }, orderBy: { createdAt: 'desc' } }) : null;
    if (!lead && !subject.conversationId) return skip('Nothing to assign: no open qualified lead or conversation');
    let user: { id: string; name: string } | null = null;
    if (action.userId) {
      user = await this.prisma.user.findFirst({ where: { id: action.userId, status: 'active', deletedAt: null }, select: { id: true, name: true } });
    } else if (action.groupId) {
      user = await this.nextInGroup(action.groupId, ctx.dryRun);
    }
    if (!user) return skip('No active user to assign to');
    if (ctx.dryRun) return { result: 'dry_run', note: `Would assign to ${user.name}` };
    if (lead) await this.prisma.crmLead.update({ where: { id: lead.id }, data: { assignedToId: user.id, assignedAt: new Date() } });
    if (subject.conversationId) await this.prisma.conversation.update({ where: { id: subject.conversationId }, data: { assignedUserId: user.id } });
    if (lead) {
      await this.prisma.notification.create({ data: { userId: user.id, type: 'lead_assigned', title: 'A qualified lead was assigned to you', link: `/qualified-leads/${lead.id}` } });
    }
    return done(`Assigned to ${user.name}`);
  }

  /** Round-robin within a group (same cursor as handover). */
  private async nextInGroup(groupId: string, peek: boolean): Promise<{ id: string; name: string } | null> {
    const members = await this.prisma.user.findMany({
      where: { status: 'active', deletedAt: null, groups: { some: { groupId } }, role: { permissions: { some: { permission: { key: 'crm:read' } } } } },
      select: { id: true, name: true },
      orderBy: { id: 'asc' },
    });
    if (!members.length) return null;
    if (peek) {
      const g = await this.prisma.group.findUnique({ where: { id: groupId }, select: { rrCursor: true } });
      return members[(g?.rrCursor ?? 0) % members.length]!;
    }
    const [row] = await this.prisma.$queryRaw<{ rr_cursor: number }[]>`
      UPDATE groups SET rr_cursor = rr_cursor + 1, updated_at = now() WHERE id = ${groupId}::uuid RETURNING rr_cursor`;
    return members[((row?.rr_cursor ?? 1) - 1) % members.length]!;
  }

  // ── Tag, pause, notify, hand over ────────────────────────────────────────

  private async tag(action: Extract<AutomationAction, { type: 'tag' }>, ctx: { subject: Subject; dryRun: boolean }): Promise<ActionResult> {
    if (!ctx.subject.companyId) return skip('No lead to tag');
    const company = await this.prisma.company.findUnique({ where: { id: ctx.subject.companyId }, select: { tags: true } });
    if (!company) return skip('No lead to tag');
    const next = [...new Set([...company.tags.filter((t) => !action.remove.includes(t)), ...action.add])].sort();
    const note = [action.add.length ? `+${action.add.join(', +')}` : '', action.remove.length ? `-${action.remove.join(', -')}` : ''].filter(Boolean).join(' ');
    if (ctx.dryRun) return { result: 'dry_run', note: `Would tag ${note}` };
    if (next.join('|') === [...company.tags].sort().join('|')) return skip('Tags already as wanted');
    await this.prisma.company.update({ where: { id: ctx.subject.companyId }, data: { tags: next } });
    return done(`Tagged ${note}`);
  }

  private async pauseCampaign(action: Extract<AutomationAction, { type: 'pause_campaign' }>, ctx: { subject: Subject; ruleName: string; dryRun: boolean }): Promise<ActionResult> {
    const id = action.campaignId ?? ctx.subject.campaignId;
    if (!id) return skip('No campaign to pause');
    const c = await this.prisma.campaign.findUnique({ where: { id } });
    if (!c || (c.status !== 'running' && c.status !== 'scheduled')) return skip('The campaign isn’t running');
    if (ctx.dryRun) return { result: 'dry_run', note: `Would pause “${c.name}”` };
    await this.prisma.campaign.update({ where: { id }, data: { status: 'paused', pausedReason: `Paused by the rule “${ctx.ruleName}”` } });
    return done(`Paused “${c.name}”`);
  }

  private async notify(action: Extract<AutomationAction, { type: 'notify' }>, ctx: { subject: Subject; ruleName: string; dryRun: boolean }): Promise<ActionResult> {
    const company = ctx.subject.companyId ? await this.prisma.company.findUnique({ where: { id: ctx.subject.companyId }, select: { name: true } }) : null;
    const title = company ? `${action.title}: ${company.name}` : action.title;
    const link = ctx.subject.conversationId ? `/conversations?id=${ctx.subject.conversationId}` : '/automation';
    const n = { type: 'automation', title: title.slice(0, 200), body: action.body ?? `From the rule “${ctx.ruleName}”`, link };
    if (action.userId) {
      const user = await this.prisma.user.findFirst({ where: { id: action.userId, status: 'active', deletedAt: null }, select: { id: true, name: true, email: true } });
      if (!user) return skip('That user isn’t active');
      if (ctx.dryRun) return { result: 'dry_run', note: `Would notify ${user.name}` };
      await this.prisma.notification.create({ data: { userId: user.id, ...n } });
      if (action.email) await this.emailStaff(user.email, n.title, `${n.body}\n\n${getEnv().PUBLIC_BASE_URL}${link}`);
      return done(`Notified ${user.name}`);
    }
    const permission = (action.permission ?? 'conversations:takeover') as PermissionKey;
    if (ctx.dryRun) return { result: 'dry_run', note: `Would notify everyone with ${permission}` };
    await this.notifications.notifyPermission(permission, n);
    return done(`Notified everyone with ${permission}`);
  }

  private async emailStaff(to: string, subject: string, text: string): Promise<void> {
    const settings = await this.channels.settings();
    const domain = settings.defaultDomainId ? await this.prisma.sendingDomain.findUnique({ where: { id: settings.defaultDomainId } }) : null;
    if (!domain) return;
    await this.email.send({
      from: `LeadPilot <${settings.fromLocalPart}@${domain.domain}>`,
      to,
      subject,
      text,
      messageId: `<automation-${Date.now()}-${Math.random().toString(36).slice(2)}@${domain.domain}>`,
      tags: { kind: 'staff_notification' },
    });
  }

  private async setHandler(action: Extract<AutomationAction, { type: 'set_handler' }>, ctx: { subject: Subject; dryRun: boolean }): Promise<ActionResult> {
    if (!ctx.subject.conversationId) return skip('No conversation');
    const c = await this.prisma.conversation.findUnique({ where: { id: ctx.subject.conversationId }, include: { contact: true } });
    if (!c) return skip('No conversation');
    if (action.handler === 'cro') {
      if (c.status === 'opted_out' || (await this.suppression.isContactSuppressed(c.contact))) return skip('The contact opted out: the agent can’t message them');
      if (c.assignedAgent === 'cro') return skip('The CRO agent already handles it');
      if (ctx.dryRun) return { result: 'dry_run', note: 'Would hand the conversation to the CRO agent' };
      await this.prisma.conversation.update({ where: { id: c.id }, data: { assignedAgent: 'cro', ...(c.status === 'escalated' ? { status: 'open', escalationReason: null } : {}) } });
      return done('Handed to the CRO agent');
    }
    if (c.assignedAgent === 'user') return skip('Staff already handle it');
    if (ctx.dryRun) return { result: 'dry_run', note: 'Would hand the conversation to staff' };
    await this.prisma.conversation.update({ where: { id: c.id }, data: { assignedAgent: 'user', aiDraft: null } });
    return done('Handed to staff');
  }
}
