import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { SendChannel } from '@leadpilot/shared';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { ChannelsService } from './channels.service';
import { ComposerService, type LeadContext } from './composer.service';
import { consentBlocks, consentMode } from './consent';
import { ConversationsService, windowOpen } from './conversations.service';
import type { EmailProvider } from './providers/email.provider';
import { ProviderError } from './providers/provider-error';
import type { WhatsappProvider } from './providers/whatsapp.provider';
import type { SendJob } from './send.queue';
import { SuppressionService } from './suppression.service';
import { EMAIL_PROVIDER, WHATSAPP_PROVIDER } from './tokens';
import { providerSends } from '../observability/metrics';

const recipientInclude = {
  contact: {
    include: { company: { include: { industry: { select: { name: true } } } } },
  },
  campaign: { include: { template: true, sendingDomain: true, waNumber: true } },
} satisfies Prisma.CampaignRecipientInclude;
type RecipientRow = Prisma.CampaignRecipientGetPayload<{ include: typeof recipientInclude }>;

export type SendOutcome = 'sent' | 'skipped' | 'requeued' | 'failed' | 'noop';

/**
 * Sends one queued item. Every check runs here, right before the provider call, so
 * nothing that changed after the campaign was built (an opt-out, a pause) is missed.
 */
@Injectable()
export class SendService {
  private readonly logger = new Logger(SendService.name);

  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(EMAIL_PROVIDER) private readonly email: EmailProvider,
    @Inject(WHATSAPP_PROVIDER) private readonly whatsapp: WhatsappProvider,
    private readonly channels: ChannelsService,
    private readonly composer: ComposerService,
    private readonly suppression: SuppressionService,
    private readonly conversations: ConversationsService,
  ) {}

  /** Throws a retryable ProviderError to let the queue retry; everything else is final. */
  async process(job: SendJob): Promise<SendOutcome> {
    return job.kind === 'recipient' ? this.sendRecipient(job.campaignId, job.contactId) : this.sendMessage(job.messageId, job.allowSuppressed ?? false);
  }

  /** Called by the worker when the last retry failed. */
  async markFailed(job: SendJob, reason: string): Promise<void> {
    if (job.kind === 'recipient') {
      await this.prisma.campaignRecipient.updateMany({
        where: { campaignId: job.campaignId, contactId: job.contactId, status: 'queued' },
        data: { status: 'failed', failureReason: reason.slice(0, 500) },
      });
    } else {
      await this.prisma.message.update({ where: { id: job.messageId }, data: { status: 'failed', error: reason.slice(0, 500) } });
    }
  }

  private async skip(r: RecipientRow, status: 'skipped_suppressed' | 'skipped_no_consent' | 'skipped_no_address', reason: string): Promise<SendOutcome> {
    await this.prisma.campaignRecipient.update({
      where: { campaignId_contactId: { campaignId: r.campaignId, contactId: r.contactId } },
      data: { status, skipReason: reason },
    });
    return 'skipped';
  }

  private leadContext(r: RecipientRow): LeadContext {
    return { contact: r.contact, company: r.contact.company };
  }

  private async sendRecipient(campaignId: string, contactId: string): Promise<SendOutcome> {
    const r = await this.prisma.campaignRecipient.findUnique({ where: { campaignId_contactId: { campaignId, contactId } }, include: recipientInclude });
    if (!r || r.status !== 'queued') return 'noop';
    const key = { campaignId_contactId: { campaignId, contactId } };
    // Paused or cancelled after queuing: put it back (resume queues it again).
    if (r.campaign.status !== 'running') {
      if (r.campaign.status === 'cancelled') return this.fail(r, 'Campaign cancelled');
      await this.prisma.campaignRecipient.update({ where: key, data: { status: 'pending', queuedAt: null } });
      return 'requeued';
    }

    const channel = r.campaign.channel as SendChannel;
    const address = channel === 'email' ? r.contact.email : r.contact.phoneE164;
    if (!address) return this.skip(r, 'skipped_no_address', channel === 'email' ? 'No email address' : 'No phone number');
    if (await this.suppression.isContactSuppressed(r.contact)) return this.skip(r, 'skipped_suppressed', 'On the suppression list');
    const blocked = consentBlocks({
      channel,
      mode: consentMode(await this.channels.consentRules(), r.contact.company.country, channel),
      optInStatus: r.contact.optInStatus,
      waOptInStatus: r.contact.waOptInStatus,
    });
    if (blocked) return this.skip(r, 'skipped_no_consent', blocked);

    const settings = await this.channels.settings();
    const template = r.campaign.template;
    let personalisation = r.personalisation;
    if (channel === 'email' && template.personalise && personalisation === null) {
      personalisation = (await this.composer.personalise(this.leadContext(r))) ?? '';
      await this.prisma.campaignRecipient.update({ where: key, data: { personalisation } });
    }
    const vars = this.composer.vars(this.leadContext(r), settings, personalisation || null);

    let providerMsgId: string;
    let body: string;
    let subject: string | null = null;
    try {
      if (channel === 'email') {
        const domain = r.campaign.sendingDomain ?? (settings.defaultDomainId ? await this.prisma.sendingDomain.findUnique({ where: { id: settings.defaultDomainId } }) : null);
        if (!domain) return this.fail(r, 'No sending domain');
        const msg = this.composer.email({ template, vars, settings, domain: domain.domain, to: address, token: r.trackingToken });
        ({ providerMsgId } = await this.email.send(msg));
        providerSends.inc({ channel: 'email' });
        body = msg.bodyText;
        subject = msg.subject;
      } else {
        if (template.waStatus !== 'approved' || !template.waTemplateName || !template.waLanguage) return this.fail(r, 'The WhatsApp template isn’t approved');
        const number = r.campaign.waNumber ?? (settings.defaultWaNumberId ? await this.prisma.waNumber.findUnique({ where: { id: settings.defaultWaNumberId } }) : null);
        if (!number) return this.fail(r, 'No WhatsApp number');
        if (number.status !== 'active') return this.fail(r, `WhatsApp number is ${number.status}`);
        const { params, preview } = this.composer.whatsappParams(template, vars);
        ({ providerMsgId } = await this.whatsapp.sendTemplate({ to: address, phoneNumberId: number.phoneNumberId, templateName: template.waTemplateName, language: template.waLanguage, params }));
        providerSends.inc({ channel: 'whatsapp' });
        body = preview;
      }
    } catch (err) {
      await this.prisma.campaignRecipient.update({ where: key, data: { attempts: { increment: 1 } } });
      if (err instanceof ProviderError && !err.retryable) return this.fail(r, err.message);
      throw err;
    }

    const sentAt = new Date();
    await this.prisma.campaignRecipient.update({
      where: key,
      data: { status: 'sent', sentAt, providerMsgId, addressHash: this.suppression.hash(address), attempts: { increment: 1 }, failureReason: null },
    });
    await this.prisma.company.updateMany({ where: { id: r.contact.companyId, status: { in: ['new', 'active'] } }, data: { status: 'contacted' } });
    const conversation = await this.conversations.findOrCreate(r.contactId, channel, { campaignId: r.campaignId, subject });
    await this.conversations.recordOutbound(conversation.id, { body, status: 'sent', providerMsgId, templateId: template.id, campaignId: r.campaignId });
    return 'sent';
  }

  private async fail(r: RecipientRow, reason: string): Promise<SendOutcome> {
    await this.prisma.campaignRecipient.update({
      where: { campaignId_contactId: { campaignId: r.campaignId, contactId: r.contactId } },
      data: { status: 'failed', failureReason: reason.slice(0, 500) },
    });
    return 'failed';
  }

  private async sendMessage(messageId: string, allowSuppressed: boolean): Promise<SendOutcome> {
    const m = await this.prisma.message.findUnique({
      where: { id: messageId },
      include: {
        template: true,
        conversation: { include: { contact: { include: { company: { include: { industry: { select: { name: true } } } } } } } },
      },
    });
    if (!m || m.status !== 'queued' || m.direction !== 'outbound') return 'noop';
    const c = m.conversation;
    const contact = c.contact;
    const channel = c.channel as SendChannel;
    const address = channel === 'email' ? contact.email : contact.phoneE164;
    const failMsg = async (error: string) => {
      await this.prisma.message.update({ where: { id: m.id }, data: { status: 'failed', error } });
      return 'failed' as const;
    };
    if (!address) return failMsg(channel === 'email' ? 'No email address' : 'No phone number');
    if (!allowSuppressed && (await this.suppression.isContactSuppressed(contact))) return failMsg('On the suppression list');

    const settings = await this.channels.settings();
    let providerMsgId: string;
    try {
      if (channel === 'whatsapp') {
        const number = settings.defaultWaNumberId ? await this.prisma.waNumber.findUnique({ where: { id: settings.defaultWaNumberId } }) : null;
        if (!number) return failMsg('No WhatsApp number');
        if (m.template) {
          if (m.template.waStatus !== 'approved' || !m.template.waTemplateName || !m.template.waLanguage) return failMsg('Template not approved');
          if (contact.waOptInStatus !== 'opted_in') return failMsg('No WhatsApp opt-in');
          const { params, preview } = this.composer.whatsappParams(m.template, this.composer.vars({ contact, company: contact.company }, settings));
          ({ providerMsgId } = await this.whatsapp.sendTemplate({ to: address, phoneNumberId: number.phoneNumberId, templateName: m.template.waTemplateName, language: m.template.waLanguage, params }));
          providerSends.inc({ channel: 'whatsapp' });
          await this.prisma.message.update({ where: { id: m.id }, data: { body: preview } });
        } else {
          // Free text only inside the 24-hour window (checked again here: the window may have closed while queued).
          if (!windowOpen(c)) return failMsg('The 24-hour window closed before this could be sent');
          ({ providerMsgId } = await this.whatsapp.sendText({ to: address, phoneNumberId: number.phoneNumberId, text: m.body }));
          providerSends.inc({ channel: 'whatsapp' });
        }
      } else {
        const domain = settings.defaultDomainId ? await this.prisma.sendingDomain.findUnique({ where: { id: settings.defaultDomainId } }) : null;
        if (!domain) return failMsg('No sending domain');
        const recipient = c.campaignId
          ? await this.prisma.campaignRecipient.findUnique({ where: { campaignId_contactId: { campaignId: c.campaignId, contactId: contact.id } }, select: { trackingToken: true } })
          : null;
        const subject = c.subject ? (c.subject.toLowerCase().startsWith('re:') ? c.subject : `Re: ${c.subject}`) : `A note from ${settings.companyName}`;
        const msg = this.composer.email({
          template: { subject, body: m.body },
          vars: {},
          settings,
          domain: domain.domain,
          to: address,
          token: recipient?.trackingToken ?? null,
          subjectOverride: subject,
          bodyOverride: m.body,
        });
        ({ providerMsgId } = await this.email.send(msg));
        providerSends.inc({ channel: 'email' });
      }
    } catch (err) {
      if (err instanceof ProviderError && !err.retryable) return failMsg(err.message);
      throw err;
    }
    await this.prisma.message.update({ where: { id: m.id }, data: { status: 'sent', providerMsgId, error: null } });
    return 'sent';
  }
}
