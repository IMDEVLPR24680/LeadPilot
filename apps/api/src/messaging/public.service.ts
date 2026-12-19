import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { UnsubscribeInfo } from '@leadpilot/shared';
import { AuditService } from '../audit/audit.service';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { ChannelsService } from './channels.service';
import { EventsService } from './events.service';
import { SuppressionService } from './suppression.service';
import { isTrackingToken, maskEmail, maskPhone } from './tracking';

/** Opens, clicks, unsubscribes and preferences: reached with the recipient's tracking token, no sign-in. */
@Injectable()
export class PublicService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly events: EventsService,
    private readonly suppression: SuppressionService,
    private readonly channels: ChannelsService,
    private readonly audit: AuditService,
  ) {}

  private async recipient(token: string) {
    if (!isTrackingToken(token)) return null;
    return this.prisma.campaignRecipient.findUnique({
      where: { trackingToken: token },
      include: { contact: { include: { company: { select: { name: true, email: true, phoneE164: true } } } } },
    });
  }

  /** Never throws: a pixel or redirect must work even when tracking can't be recorded. */
  async open(token: string): Promise<void> {
    if (!(await this.recipient(token))) return;
    // One open per recipient is all we count, so the event id makes repeats no-ops.
    await this.events.ingestEmail('tracking', [{ eventId: `open:${token}`, type: 'open', trackingToken: token, occurredAt: new Date() }]).catch(() => undefined);
  }

  async click(token: string, url: string): Promise<void> {
    if (!(await this.recipient(token))) return;
    const urlHash = createHash('sha256').update(url).digest('hex').slice(0, 16);
    await this.events.ingestEmail('tracking', [{ eventId: `click:${token}:${urlHash}`, type: 'click', trackingToken: token, occurredAt: new Date() }]).catch(() => undefined);
  }

  async info(token: string): Promise<UnsubscribeInfo> {
    const r = await this.recipient(token);
    if (!r) throw new NotFoundException({ code: 'LINK_INVALID', message: 'This link is not valid' });
    const settings = await this.channels.settings();
    const address = r.contact.email ?? r.contact.company.email ?? r.contact.phoneE164 ?? '';
    const suppressed = await this.suppression.isContactSuppressed(r.contact);
    return {
      companyName: r.contact.company.name,
      senderCompany: settings.companyName,
      maskedAddress: address.includes('@') ? maskEmail(address) : address ? maskPhone(address) : '',
      unsubscribed: suppressed || r.unsubscribed,
      whatsappOptIn: r.contact.waOptInStatus === 'opted_in',
      canOptInWhatsapp: !!r.contact.phoneE164 && !suppressed,
    };
  }

  /** One click, from the email footer or the mail client (RFC 8058). Idempotent. */
  async unsubscribe(token: string, via: 'page' | 'one_click'): Promise<boolean> {
    const r = await this.recipient(token);
    if (!r) return false;
    await this.prisma.campaignRecipient.update({
      where: { campaignId_contactId: { campaignId: r.campaignId, contactId: r.contactId } },
      data: { unsubscribed: true },
    });
    await this.suppression.suppressContact(r.contactId, 'unsubscribe', via === 'page' ? 'unsubscribe page' : 'one-click unsubscribe');
    return true;
  }

  /** The person themself asks (or stops asking) for WhatsApp messages. */
  async preferences(token: string, whatsappOptIn: boolean): Promise<UnsubscribeInfo> {
    const r = await this.recipient(token);
    if (!r) throw new NotFoundException({ code: 'LINK_INVALID', message: 'This link is not valid' });
    if (whatsappOptIn) {
      if (r.contact.phoneE164 && !(await this.suppression.isContactSuppressed(r.contact))) {
        await this.prisma.contact.update({ where: { id: r.contactId }, data: { waOptInStatus: 'opted_in', waOptInSource: 'Preferences page', waOptInAt: new Date() } });
        await this.audit.record({ action: 'contact.wa_opt_in', entity: 'Contact', entityId: r.contactId, after: { source: 'preferences page' } });
      }
    } else if (r.contact.waOptInStatus === 'opted_in') {
      await this.prisma.contact.update({ where: { id: r.contactId }, data: { waOptInStatus: 'opted_out', waOptInSource: 'Preferences page', waOptInAt: new Date() } });
      if (r.contact.phoneE164) await this.suppression.suppressAddress('whatsapp', r.contact.phoneE164, 'unsubscribe', 'preferences page', r.contactId);
    }
    return this.info(token);
  }
}
