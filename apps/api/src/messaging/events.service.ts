import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Worker } from 'bullmq';
import { Prisma, type ProviderEvent } from '@prisma/client';
import { isOptOutMessage } from '@leadpilot/shared';
import { AuditService } from '../audit/audit.service';
import { getEnv } from '../config/env';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { NotificationsService } from '../notifications/notifications.service';
import { dedupeHash, normaliseName } from '../leads/lead-normalise';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { CampaignMetricsService } from './campaign-metrics.service';
import { ChannelsService, isQualityDowngrade } from './channels.service';
import { ConversationsService } from './conversations.service';
import { CroQueue } from './cro.queue';
import { AutomationOutbox } from '../automation/outbox';
import type { EmailEvent } from './providers/email.provider';
import type { WaEvent } from './providers/whatsapp.provider';
import { EVENTS_QUEUE, EventsQueue, type EventJob } from './events.queue';
import { SendQueue, bullConnection } from './send.queue';
import { SuppressionService } from './suppression.service';

const MAX_ATTEMPTS = 5;
/** Queue mode: an event never tried is the worker's for this long before the dispatcher's retry takes it. */
const QUEUED_GRACE_MS = 15 * 60_000;
const WA_STATUS_RANK: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3 };
/** Meta codes meaning the number can't receive WhatsApp messages. */
const UNREACHABLE_CODES = new Set([131026]);

type StoredEvent = { provider: string; eventId: string; type: string; providerMsgId?: string; occurredAt: Date; payload: unknown };

/**
 * Provider events: each is stored once (provider + event id, so webhook retries are
 * ignored), then applied, in the request or by the worker (WEBHOOK_APPLY). Failed
 * applications are retried by the dispatcher.
 */
@Injectable()
export class EventsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(EventsService.name);
  private worker?: Worker<EventJob>;

  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly crypto: FieldCrypto,
    private readonly suppression: SuppressionService,
    private readonly conversations: ConversationsService,
    private readonly metrics: CampaignMetricsService,
    private readonly channels: ChannelsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly queue: SendQueue,
    private readonly cro: CroQueue,
    private readonly outbox: AutomationOutbox,
    private readonly eventsQueue: EventsQueue,
  ) {}

  onApplicationBootstrap(): void {
    if (!getEnv().RUN_WORKERS) return;
    this.worker = new Worker<EventJob>(
      EVENTS_QUEUE,
      async (job) => {
        const row = await this.prisma.providerEvent.findUnique({ where: { id: job.data.eventId } });
        if (row && !row.processedAt) await this.apply(row);
      },
      { connection: bullConnection(), concurrency: 8 },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close().catch(() => undefined);
  }

  async ingestEmail(provider: string, events: EmailEvent[]): Promise<{ stored: number; duplicates: number }> {
    return this.ingest(
      events.map((e) => ({ provider, eventId: e.eventId, type: `email.${e.type}`, providerMsgId: e.providerMsgId, occurredAt: e.occurredAt, payload: e })),
    );
  }

  async ingestWhatsapp(provider: string, events: WaEvent[]): Promise<{ stored: number; duplicates: number }> {
    return this.ingest(
      events.map((e) => ({
        provider,
        eventId: e.eventId,
        type: `wa.${e.kind}`,
        providerMsgId: 'providerMsgId' in e ? e.providerMsgId : undefined,
        occurredAt: e.occurredAt,
        payload: e,
      })),
    );
  }

  private async ingest(events: StoredEvent[]) {
    let stored = 0;
    let duplicates = 0;
    for (const e of events) {
      let row: ProviderEvent;
      try {
        row = await this.prisma.providerEvent.create({
          data: { provider: e.provider, eventId: e.eventId.slice(0, 300), type: e.type, providerMsgId: e.providerMsgId ?? null, occurredAt: e.occurredAt, payload: JSON.stringify(e.payload) },
        });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          duplicates++;
          continue;
        }
        throw err;
      }
      stored++;
      if (getEnv().WEBHOOK_APPLY === 'queue') {
        // If this fails the event is still stored; the dispatcher's retry applies it later.
        await this.eventsQueue.add(row.id).catch((err: Error) => this.logger.warn(`Event ${row.eventId} not queued: ${err.message}`));
      } else {
        await this.apply(row);
      }
    }
    return { stored, duplicates };
  }

  /** Applies one stored event; on error it's kept for a retry. */
  async apply(row: ProviderEvent): Promise<void> {
    try {
      const payload = JSON.parse(this.crypto.decrypt(row.payload));
      if (row.type.startsWith('email.')) await this.applyEmail({ ...payload, occurredAt: new Date(payload.occurredAt) } as EmailEvent);
      else await this.applyWhatsapp({ ...payload, occurredAt: new Date(payload.occurredAt) } as WaEvent);
      await this.prisma.providerEvent.update({ where: { id: row.id }, data: { processedAt: new Date(), attempts: { increment: 1 }, error: null } });
    } catch (err) {
      this.logger.error(`Event ${row.type} ${row.eventId} failed: ${(err as Error).message}`);
      await this.prisma.providerEvent.update({ where: { id: row.id }, data: { attempts: { increment: 1 }, error: (err as Error).message.slice(0, 500) } });
    }
  }

  /** Retries events that failed (dispatcher). Gives up after 5 attempts and tells admins. */
  async retryFailed(): Promise<number> {
    const rows = await this.prisma.providerEvent.findMany({
      where: {
        processedAt: null,
        attempts: { lt: MAX_ATTEMPTS },
        OR: [
          // Failed at least once: retry after a minute.
          { attempts: { gt: 0 }, createdAt: { lt: new Date(Date.now() - 60_000) } },
          // Never tried (lost before or during the apply): wait for the queue first in queue mode.
          { attempts: 0, createdAt: { lt: new Date(Date.now() - (getEnv().WEBHOOK_APPLY === 'queue' ? QUEUED_GRACE_MS : 60_000)) } },
        ],
      },
      take: 50,
      orderBy: { createdAt: 'asc' },
    });
    for (const row of rows) {
      await this.apply(row);
      const after = await this.prisma.providerEvent.findUnique({ where: { id: row.id }, select: { processedAt: true, attempts: true } });
      if (!after?.processedAt && (after?.attempts ?? 0) >= MAX_ATTEMPTS) {
        await this.notifications.notifyPermission('channels:manage', {
          type: 'event_failed',
          title: 'A provider event couldn’t be processed',
          body: `${row.type} ${row.eventId} failed ${MAX_ATTEMPTS} times`,
        });
      }
    }
    return rows.length;
  }

  // ── Email ────────────────────────────────────────────────────────────────

  private async findRecipient(e: { trackingToken?: string; providerMsgId?: string }) {
    if (e.trackingToken) {
      const r = await this.prisma.campaignRecipient.findUnique({ where: { trackingToken: e.trackingToken } });
      if (r) return r;
    }
    if (e.providerMsgId) return this.prisma.campaignRecipient.findFirst({ where: { providerMsgId: e.providerMsgId } });
    return null;
  }

  private async applyEmail(e: EmailEvent): Promise<void> {
    const r = await this.findRecipient(e);
    if (!r) {
      if (e.type === 'reply') this.logger.warn('Reply with no matching recipient token: ignored');
      return;
    }
    const key = { campaignId_contactId: { campaignId: r.campaignId, contactId: r.contactId } };
    switch (e.type) {
      case 'delivery':
        await this.prisma.campaignRecipient.update({ where: key, data: { deliveredAt: r.deliveredAt ?? e.occurredAt, ...(r.status === 'sent' ? { status: 'delivered' } : {}) } });
        break;
      case 'open':
        await this.prisma.campaignRecipient.update({ where: key, data: { openedAt: r.openedAt ?? e.occurredAt } });
        if (!r.openedAt) await this.outbox.emit('email.opened', { contactId: r.contactId, campaignId: r.campaignId });
        break;
      case 'click':
        await this.prisma.campaignRecipient.update({ where: key, data: { clickedAt: r.clickedAt ?? e.occurredAt, openedAt: r.openedAt ?? e.occurredAt } });
        if (!r.openedAt) await this.outbox.emit('email.opened', { contactId: r.contactId, campaignId: r.campaignId });
        await this.outbox.emit('email.clicked', { contactId: r.contactId, campaignId: r.campaignId });
        break;
      case 'bounce': {
        await this.prisma.campaignRecipient.update({ where: key, data: { bounced: true, status: 'bounced', failureReason: e.detail ?? 'Bounced' } });
        const contact = await this.prisma.contact.findUnique({ where: { id: r.contactId }, select: { email: true } });
        // Hard bounces never get retried; soft bounces only count towards the bounce rate.
        if (e.permanent && contact?.email) await this.suppression.suppressAddress('email', contact.email, 'bounce', 'webhook', r.contactId);
        await this.metrics.checkAutoPause(r.campaignId);
        break;
      }
      case 'complaint':
        await this.prisma.campaignRecipient.update({ where: key, data: { complained: true, unsubscribed: true } });
        // A spam complaint is an opt-out everywhere.
        await this.suppression.suppressContact(r.contactId, 'complaint', 'webhook');
        await this.metrics.checkAutoPause(r.campaignId);
        break;
      case 'reject':
        await this.prisma.campaignRecipient.update({ where: key, data: { status: 'failed', failureReason: e.detail ?? 'Rejected by the provider' } });
        break;
      case 'reply': {
        await this.prisma.campaignRecipient.update({ where: key, data: { repliedAt: r.repliedAt ?? e.occurredAt } });
        const conversation = await this.conversations.findOrCreate(r.contactId, 'email', { campaignId: r.campaignId, subject: e.reply?.subject });
        await this.conversations.recordInbound(conversation, { body: e.reply?.text ?? '', receivedAt: e.occurredAt });
        await this.prisma.company.updateMany({ where: { contacts: { some: { id: r.contactId } }, status: { in: ['new', 'active', 'contacted'] } }, data: { status: 'active' } });
        if (e.reply?.text && isOptOutMessage(e.reply.text, await this.channels.keywordList())) {
          await this.prisma.campaignRecipient.update({ where: key, data: { unsubscribed: true } });
          await this.suppression.suppressContact(r.contactId, 'unsubscribe', 'email reply');
        } else {
          await this.outbox.emit('email.replied', { contactId: r.contactId, conversationId: conversation.id, campaignId: r.campaignId });
          await this.askAgent(conversation.id, e.occurredAt);
        }
        break;
      }
      default:
        break;
    }
  }

  // ── WhatsApp ─────────────────────────────────────────────────────────────

  private async applyWhatsapp(e: WaEvent): Promise<void> {
    switch (e.kind) {
      case 'message':
        return this.inboundWhatsapp(e);
      case 'status':
        return this.whatsappStatus(e);
      case 'template_status':
        return this.templateStatus(e);
      case 'quality':
        return this.qualityChange(e.displayNumber, e.event);
    }
  }

  /** Finds the contact by phone, or creates an inbound lead: they messaged us first, so that is consent. */
  private async contactForPhone(phone: string, profileName?: string) {
    const phoneHash = this.crypto.blindIndex(phone);
    const existing = await this.prisma.contact.findFirst({ where: { phoneHash }, orderBy: { updatedAt: 'desc' } });
    if (existing) return existing;
    const name = profileName?.trim() || `WhatsApp ${phone}`;
    const company = await this.prisma.company.create({
      data: {
        name,
        normalizedName: normaliseName(name),
        phoneE164: phone,
        phoneHash,
        sourceType: 'inbound',
        sourceUrl: 'whatsapp:inbound',
        lawfulBasis: 'consent',
        status: 'review',
        reviewReason: 'Messaged us on WhatsApp: add the company details',
        dedupeHash: dedupeHash({ domain: null, normalizedName: normaliseName(name), phoneE164: phone, city: null }),
        lastSeenAt: new Date(),
      },
    });
    await this.notifications.notifyPermission('conversations:read', {
      type: 'inbound_lead',
      title: `New WhatsApp contact: ${name}`,
      body: 'Someone messaged the WhatsApp number. They’re in the review queue.',
      link: `/leads/review`,
    });
    return this.prisma.contact.create({ data: { companyId: company.id, name: profileName ?? null, phoneE164: phone, phoneHash, isGeneral: false } });
  }

  private async inboundWhatsapp(e: Extract<WaEvent, { kind: 'message' }>): Promise<void> {
    const contact = await this.contactForPhone(e.from, e.profileName);
    const conversation = await this.conversations.findOrCreate(contact.id, 'whatsapp');
    await this.conversations.recordInbound(conversation, { body: e.text, providerMsgId: e.providerMsgId, receivedAt: e.occurredAt });

    const latest = await this.prisma.campaignRecipient.findFirst({
      where: { contactId: contact.id, campaign: { channel: 'whatsapp' }, sentAt: { not: null } },
      orderBy: { sentAt: 'desc' },
    });
    if (latest && !latest.repliedAt) {
      await this.prisma.campaignRecipient.update({ where: { campaignId_contactId: { campaignId: latest.campaignId, contactId: contact.id } }, data: { repliedAt: e.occurredAt } });
    }

    if (isOptOutMessage(e.text, await this.channels.keywordList())) {
      if (latest) {
        await this.prisma.campaignRecipient.update({ where: { campaignId_contactId: { campaignId: latest.campaignId, contactId: contact.id } }, data: { unsubscribed: true } });
      }
      await this.suppression.suppressContact(contact.id, 'stop_keyword', 'whatsapp keyword');
      // One confirmation, inside the window the message just opened.
      const urdu = /[\u0600-\u06FF]/.test(e.text);
      const settings = await this.channels.settings();
      const text = urdu
        ? `آپ کو ${settings.companyName} کے پیغامات سے ہٹا دیا گیا ہے۔ اب آپ کو مزید پیغامات نہیں بھیجے جائیں گے۔`
        : `You've been unsubscribed from ${settings.companyName} messages. We won't message you again.`;
      const msg = await this.conversations.recordOutbound(conversation.id, { body: text, status: 'queued' });
      await this.queue.addMessage(msg.id, true);
      return;
    }

    // Messaging us is an opt-in to replies, unless they opted out before (then staff decide).
    if (contact.waOptInStatus !== 'opted_out') {
      await this.prisma.contact.update({
        where: { id: contact.id },
        data: { waOptInStatus: 'opted_in', waOptInSource: contact.waOptInSource ?? 'Messaged us on WhatsApp', waOptInAt: contact.waOptInAt ?? e.occurredAt },
      });
    }
    await this.outbox.emit('wa.replied', { contactId: contact.id, conversationId: conversation.id, campaignId: latest?.campaignId ?? null });
    await this.askAgent(conversation.id, e.occurredAt);
  }

  /** Queues a CRO agent turn. The job itself decides whether the agent may answer. Never throws. */
  private async askAgent(conversationId: string, inboundAt: Date): Promise<void> {
    try {
      const settings = await this.prisma.croSettings.findUnique({ where: { id: 1 }, select: { replyDelaySeconds: true } });
      await this.cro.schedule(conversationId, inboundAt, settings?.replyDelaySeconds ?? 45);
    } catch (err) {
      this.logger.error(`Couldn't queue the CRO agent: ${(err as Error).message}`);
    }
  }

  private async whatsappStatus(e: Extract<WaEvent, { kind: 'status' }>): Promise<void> {
    const message = await this.prisma.message.findUnique({ where: { providerMsgId: e.providerMsgId } });
    if (message) {
      const regress = e.status !== 'failed' && (WA_STATUS_RANK[message.status ?? 'queued'] ?? 0) >= WA_STATUS_RANK[e.status]!;
      if (!regress) {
        await this.prisma.message.update({
          where: { id: message.id },
          data: { status: e.status, ...(e.status === 'failed' ? { error: [e.errorCode, e.errorTitle].filter(Boolean).join(' ') || 'Failed' } : {}) },
        });
      }
    }
    const r = await this.prisma.campaignRecipient.findFirst({ where: { providerMsgId: e.providerMsgId } });
    if (!r) return;
    const key = { campaignId_contactId: { campaignId: r.campaignId, contactId: r.contactId } };
    if (e.status === 'delivered') await this.prisma.campaignRecipient.update({ where: key, data: { deliveredAt: r.deliveredAt ?? e.occurredAt, ...(r.status === 'sent' ? { status: 'delivered' } : {}) } });
    if (e.status === 'read') {
      await this.prisma.campaignRecipient.update({
        where: key,
        data: { readAt: r.readAt ?? e.occurredAt, deliveredAt: r.deliveredAt ?? e.occurredAt, ...(r.status === 'sent' ? { status: 'delivered' } : {}) },
      });
    }
    if (e.status === 'failed') {
      const unreachable = e.errorCode !== undefined && UNREACHABLE_CODES.has(e.errorCode);
      await this.prisma.campaignRecipient.update({
        where: key,
        data: { status: 'failed', failureReason: unreachable ? 'Not reachable on WhatsApp' : [e.errorCode, e.errorTitle].filter(Boolean).join(' ') || 'Failed' },
      });
    }
  }

  private async templateStatus(e: Extract<WaEvent, { kind: 'template_status' }>): Promise<void> {
    const map: Record<string, 'pending' | 'approved' | 'rejected' | 'paused' | 'disabled'> = {
      APPROVED: 'approved',
      REJECTED: 'rejected',
      PAUSED: 'paused',
      DISABLED: 'disabled',
      PENDING: 'pending',
      PENDING_DELETION: 'disabled',
      FLAGGED: 'paused',
    };
    const status = map[e.status.toUpperCase()];
    if (!status) return;
    const t = await this.prisma.template.findFirst({
      where: { OR: [{ waExternalId: e.externalId }, { waTemplateName: e.name, ...(e.language ? { waLanguage: e.language } : {}) }], channel: 'whatsapp' },
    });
    if (!t) return;
    await this.prisma.template.update({ where: { id: t.id }, data: { waStatus: status, waExternalId: t.waExternalId ?? e.externalId, waRejectedReason: e.reason ?? null } });
    if (status !== 'approved') {
      await this.notifications.notifyPermission('templates:manage', {
        type: 'template_status',
        title: `WhatsApp template ${status}: ${t.name}`,
        body: e.reason,
        link: '/templates',
      });
    }
  }

  /** Quality webhook or daily poll. Any downgrade pauses every running WhatsApp campaign on that number. */
  async qualityChange(displayNumber: string, event: string, polledRating?: string): Promise<void> {
    const number = await this.prisma.waNumber.findFirst({ where: { displayNumber } });
    if (!number) return;
    const upper = event.toUpperCase();
    const rating = polledRating ?? (upper === 'DOWNGRADE' || upper === 'FLAGGED' ? (upper === 'DOWNGRADE' ? 'RED' : 'YELLOW') : upper === 'UPGRADE' || upper === 'UNFLAGGED' ? 'GREEN' : number.qualityRating);
    const downgraded = isQualityDowngrade(number.qualityRating, rating) || upper === 'DOWNGRADE' || upper === 'FLAGGED';
    await this.prisma.waNumber.update({ where: { id: number.id }, data: { qualityRating: rating, status: downgraded ? 'flagged' : rating === 'GREEN' ? 'active' : number.status } });
    if (!downgraded) return;
    await this.audit.record({ action: 'wa.quality_downgrade', entity: 'WaNumber', entityId: number.id, before: { qualityRating: number.qualityRating }, after: { qualityRating: rating, event } });
    const settings = await this.channels.settings();
    const campaigns = await this.prisma.campaign.findMany({
      where: {
        channel: 'whatsapp',
        status: { in: ['running', 'scheduled'] },
        OR: [{ waNumberId: number.id }, ...(settings.defaultWaNumberId === number.id ? [{ waNumberId: null }] : [])],
      },
      select: { id: true, name: true },
    });
    for (const c of campaigns) {
      await this.metrics.pause(c.id, c.name, `Auto-paused: WhatsApp quality for ${number.displayNumber} dropped to ${rating}`, 'campaign.auto_paused');
    }
    await this.notifications.notifyPermission('channels:manage', {
      type: 'wa_quality',
      title: `WhatsApp quality dropped: ${number.displayNumber}`,
      body: `Rating ${rating}. ${campaigns.length} campaign(s) paused. Sending from this number is stopped until the rating recovers.`,
      link: '/channels',
    });
  }
}
