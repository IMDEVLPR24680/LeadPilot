import { Inject, Injectable } from '@nestjs/common';
import { BOUNCE_MIN_SAMPLE, BOUNCE_PAUSE_RATE, COMPLAINT_PAUSE_RATE, type CampaignStats } from '@leadpilot/shared';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';

/** Whether a campaign must stop: bounce rate > 5% (after 20 sends) or complaint rate > 0.1%. */
export function autoPauseReason(s: Pick<CampaignStats, 'sent' | 'bounced' | 'complained'>): string | null {
  if (s.sent === 0) return null;
  const bounceRate = s.bounced / s.sent;
  const complaintRate = s.complained / s.sent;
  if (s.sent >= BOUNCE_MIN_SAMPLE && bounceRate > BOUNCE_PAUSE_RATE) {
    return `Bounce rate ${(bounceRate * 100).toFixed(1)}% is over ${BOUNCE_PAUSE_RATE * 100}% (${s.bounced} of ${s.sent})`;
  }
  if (complaintRate > COMPLAINT_PAUSE_RATE) {
    return `Complaint rate ${(complaintRate * 100).toFixed(2)}% is over ${COMPLAINT_PAUSE_RATE * 100}% (${s.complained} of ${s.sent})`;
  }
  return null;
}

@Injectable()
export class CampaignMetricsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async stats(campaignId: string): Promise<CampaignStats> {
    const where = { campaignId };
    const [byStatus, sent, delivered, read, opened, clicked, replied, bounced, complained, unsubscribed] = await Promise.all([
      this.prisma.campaignRecipient.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.prisma.campaignRecipient.count({ where: { ...where, sentAt: { not: null } } }),
      this.prisma.campaignRecipient.count({ where: { ...where, deliveredAt: { not: null } } }),
      this.prisma.campaignRecipient.count({ where: { ...where, readAt: { not: null } } }),
      this.prisma.campaignRecipient.count({ where: { ...where, openedAt: { not: null } } }),
      this.prisma.campaignRecipient.count({ where: { ...where, clickedAt: { not: null } } }),
      this.prisma.campaignRecipient.count({ where: { ...where, repliedAt: { not: null } } }),
      this.prisma.campaignRecipient.count({ where: { ...where, bounced: true } }),
      this.prisma.campaignRecipient.count({ where: { ...where, complained: true } }),
      this.prisma.campaignRecipient.count({ where: { ...where, unsubscribed: true } }),
    ]);
    const n = (status: string) => byStatus.find((b) => b.status === status)?._count._all ?? 0;
    const total = byStatus.reduce((a, b) => a + b._count._all, 0);
    return {
      total,
      pending: n('pending'),
      queued: n('queued'),
      sent,
      delivered,
      read,
      opened,
      clicked,
      replied,
      bounced,
      complained,
      unsubscribed,
      failed: n('failed'),
      skipped: { suppressed: n('skipped_suppressed'), noConsent: n('skipped_no_consent'), noAddress: n('skipped_no_address') },
      bounceRate: sent ? bounced / sent : 0,
      complaintRate: sent ? complained / sent : 0,
    };
  }

  /** Pauses a running campaign whose rates crossed the limits. Returns the reason when it paused. */
  async checkAutoPause(campaignId: string): Promise<string | null> {
    const campaign = await this.prisma.campaign.findUnique({ where: { id: campaignId }, select: { id: true, name: true, status: true } });
    if (!campaign || campaign.status !== 'running') return null;
    const reason = autoPauseReason(await this.stats(campaignId));
    if (!reason) return null;
    await this.pause(campaign.id, campaign.name, `Auto-paused: ${reason}`, 'campaign.auto_paused');
    return reason;
  }

  async pause(id: string, name: string, reason: string, auditAction: string): Promise<void> {
    const updated = await this.prisma.campaign.updateMany({ where: { id, status: { in: ['running', 'scheduled'] } }, data: { status: 'paused', pausedReason: reason } });
    if (!updated.count) return;
    await this.audit.record({ action: auditAction, entity: 'Campaign', entityId: id, after: { reason } });
    await this.notifications.notifyPermission('campaigns:launch', {
      type: 'campaign_paused',
      title: `Campaign paused: ${name}`,
      body: reason,
      link: `/campaigns/${id}`,
    });
  }
}
