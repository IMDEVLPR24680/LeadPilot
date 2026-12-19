import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { Campaign } from '@prisma/client';
import { Worker } from 'bullmq';
import Redis from 'ioredis';
import { throttleSchema, type SendWindow, type Throttle } from '@leadpilot/shared';
import { getEnv } from '../config/env';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { REDIS } from '../redis/redis.module';
import { CampaignMetricsService } from './campaign-metrics.service';
import { ChannelsService } from './channels.service';
import { EventsService } from './events.service';
import type { WhatsappProvider } from './providers/whatsapp.provider';
import { SEND_JOB_OPTIONS, SEND_QUEUE, SendQueue, bullConnection, type SendJob } from './send.queue';
import { SendService } from './send.service';
import { WHATSAPP_PROVIDER } from './tokens';

const TICK_MS = 15_000;
const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** Whether `now` falls in the window, in the campaign's time zone. No window = any time. */
export function inSendWindow(window: SendWindow | null | undefined, timezone: string, now = new Date()): boolean {
  if (!window) return true;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(now);
  const day = WEEKDAYS[parts.find((p) => p.type === 'weekday')?.value ?? ''] ?? 0;
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? -1);
  return window.days.includes(day) && hour >= window.startHour && hour < window.endHour;
}

/**
 * Feeds the send queue. Every 15 seconds, for each running campaign inside its send
 * window, it queues as many pending recipients as the campaign throttle and the sending
 * domain's (or WhatsApp number's) caps allow. Caps count every campaign on that domain.
 */
@Injectable()
export class DispatcherService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DispatcherService.name);
  private timer?: NodeJS.Timeout;
  private worker?: Worker<SendJob>;
  private ticking = false;

  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(WHATSAPP_PROVIDER) private readonly whatsapp: WhatsappProvider,
    private readonly queue: SendQueue,
    private readonly send: SendService,
    private readonly metrics: CampaignMetricsService,
    private readonly events: EventsService,
    private readonly channels: ChannelsService,
  ) {}

  onApplicationBootstrap(): void {
    if (!getEnv().RUN_WORKERS) return;
    this.worker = new Worker<SendJob>(SEND_QUEUE, (job) => this.send.process(job.data), { connection: bullConnection(), concurrency: 2 });
    this.worker.on('failed', (job, err) => {
      if (job && job.attemptsMade >= (job.opts.attempts ?? SEND_JOB_OPTIONS.attempts ?? 1)) {
        // Out of retries: the job stays in the failed set (dead-letter queue), the row says why.
        void this.send.markFailed(job.data, err.message);
      }
    });
    this.timer = setInterval(() => void this.tickLocked(), TICK_MS);
    this.logger.log('Send worker and campaign dispatcher started');
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.worker?.close().catch(() => undefined);
  }

  /** One dispatcher at a time across processes. */
  private async tickLocked(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const ok = await this.redis.set('lp:lock:dispatcher', String(process.pid), 'PX', TICK_MS - 1000, 'NX');
      if (ok) await this.tick();
    } catch (err) {
      this.logger.error(`Dispatcher tick failed: ${(err as Error).message}`);
    } finally {
      this.ticking = false;
    }
  }

  async tick(now = new Date()): Promise<{ queued: number }> {
    const due = await this.prisma.campaign.findMany({ where: { status: 'scheduled', startAt: { lte: now } }, select: { id: true } });
    for (const c of due) await this.prisma.campaign.update({ where: { id: c.id }, data: { status: 'running', startedAt: now } });

    let queued = 0;
    const running = await this.prisma.campaign.findMany({ where: { status: 'running' } });
    for (const c of running) {
      if (await this.metrics.checkAutoPause(c.id)) continue;
      queued += await this.dispatchCampaign(c, now);
    }
    await this.events.retryFailed();
    await this.dailyQualityPoll(now);
    return { queued };
  }

  private throttle(c: Campaign): Throttle {
    const parsed = throttleSchema.safeParse(c.throttle ?? {});
    return parsed.success ? parsed.data : throttleSchema.parse({});
  }

  async dispatchCampaign(c: Campaign, now = new Date()): Promise<number> {
    const [pending, inFlight] = await Promise.all([
      this.prisma.campaignRecipient.count({ where: { campaignId: c.id, status: 'pending' } }),
      this.prisma.campaignRecipient.count({ where: { campaignId: c.id, status: 'queued' } }),
    ]);
    if (pending === 0) {
      if (inFlight === 0) await this.prisma.campaign.update({ where: { id: c.id }, data: { status: 'completed', completedAt: now } });
      return 0;
    }
    if (!inSendWindow(c.sendWindow as SendWindow | null, c.timezone, now)) return 0;

    const t = this.throttle(c);
    const minuteAgo = new Date(now.getTime() - 60_000);
    const hourAgo = new Date(now.getTime() - 3600_000);
    const dayAgo = new Date(now.getTime() - 86_400_000);
    const [lastMinute, lastDay] = await Promise.all([
      this.prisma.campaignRecipient.count({ where: { campaignId: c.id, queuedAt: { gte: minuteAgo } } }),
      this.prisma.campaignRecipient.count({ where: { campaignId: c.id, queuedAt: { gte: dayAgo } } }),
    ]);
    let allowance = Math.min(t.perMinute - lastMinute, t.perDay - lastDay, pending);

    // Caps shared by every campaign on the same domain / number.
    const settings = await this.channels.settings();
    if (c.channel === 'email') {
      const domainId = c.sendingDomainId ?? settings.defaultDomainId;
      const domain = domainId ? await this.prisma.sendingDomain.findUnique({ where: { id: domainId } }) : null;
      if (domain) {
        const scope = { campaign: { channel: 'email' as const, OR: [{ sendingDomainId: domain.id }, ...(settings.defaultDomainId === domain.id ? [{ sendingDomainId: null }] : [])] } };
        const [hour, day] = await Promise.all([
          this.prisma.campaignRecipient.count({ where: { ...scope, queuedAt: { gte: hourAgo } } }),
          this.prisma.campaignRecipient.count({ where: { ...scope, queuedAt: { gte: dayAgo } } }),
        ]);
        allowance = Math.min(allowance, domain.hourlyCap - hour, domain.dailyCap - day);
      }
    } else {
      const numberId = c.waNumberId ?? settings.defaultWaNumberId;
      const number = numberId ? await this.prisma.waNumber.findUnique({ where: { id: numberId } }) : null;
      if (number) {
        if (number.status !== 'active') return 0;
        const scope = { campaign: { channel: 'whatsapp' as const, OR: [{ waNumberId: number.id }, ...(settings.defaultWaNumberId === number.id ? [{ waNumberId: null }] : [])] } };
        const [hour, day] = await Promise.all([
          this.prisma.campaignRecipient.count({ where: { ...scope, queuedAt: { gte: hourAgo } } }),
          this.prisma.campaignRecipient.count({ where: { ...scope, queuedAt: { gte: dayAgo } } }),
        ]);
        allowance = Math.min(allowance, number.hourlyCap - hour, number.dailyCap - day);
      }
    }
    if (allowance <= 0) return 0;

    const batch = await this.prisma.campaignRecipient.findMany({ where: { campaignId: c.id, status: 'pending' }, select: { contactId: true }, take: allowance, orderBy: { trackingToken: 'asc' } });
    let queued = 0;
    for (const r of batch) {
      const claimed = await this.prisma.campaignRecipient.updateMany({ where: { campaignId: c.id, contactId: r.contactId, status: 'pending' }, data: { status: 'queued', queuedAt: now } });
      if (!claimed.count) continue;
      await this.queue.addRecipient(c.id, r.contactId, now);
      queued++;
    }
    return queued;
  }

  /** Once a day, asks the provider for each number's quality rating (webhooks can be missed). */
  private async dailyQualityPoll(now: Date): Promise<void> {
    const key = `lp:wa-quality-poll:${now.toISOString().slice(0, 10)}`;
    if (!(await this.redis.set(key, '1', 'EX', 2 * 86_400, 'NX'))) return;
    for (const n of await this.prisma.waNumber.findMany()) {
      try {
        const status = await this.whatsapp.getPhoneNumber(n.phoneNumberId);
        await this.prisma.waNumber.update({ where: { id: n.id }, data: { messagingLimit: status.messagingLimit ?? n.messagingLimit, verifiedName: status.verifiedName ?? n.verifiedName } });
        if (status.qualityRating !== n.qualityRating) await this.events.qualityChange(n.displayNumber, 'POLL', status.qualityRating);
      } catch (err) {
        this.logger.warn(`Quality poll for ${n.displayNumber} failed: ${(err as Error).message}`);
      }
    }
  }
}
