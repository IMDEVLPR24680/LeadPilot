import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CrmStageValue } from '@leadpilot/shared';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { createConnector, type CrmConnector } from './connector';

/** Sends leads to the external CRM, if one is set up. Failures are kept on the lead and retried. */
@Injectable()
export class CrmPushService {
  private readonly logger = new Logger(CrmPushService.name);

  constructor(@Inject(PRISMA) private readonly prisma: AppPrismaClient) {}

  async connector(): Promise<CrmConnector | null> {
    const row = await this.prisma.crmConnector.findFirst({ where: { active: true }, orderBy: { updatedAt: 'desc' } });
    return row ? createConnector(row.kind) : null;
  }

  /** Never throws. */
  async push(leadId: string): Promise<void> {
    const connector = await this.connector();
    if (!connector) return;
    const lead = await this.prisma.crmLead.findUnique({
      where: { id: leadId },
      include: { company: { include: { industry: true } }, contact: true, qualification: true, assignedTo: { select: { email: true } } },
    });
    if (!lead || lead.externalCrmId) return;
    try {
      const { externalId } = await connector.pushLead({
        id: lead.id,
        companyName: lead.company.name,
        website: lead.company.website,
        industry: lead.company.industry?.name ?? null,
        city: lead.company.city,
        country: lead.company.country,
        contactName: lead.contact.name,
        email: lead.contact.email ?? lead.company.email,
        phone: lead.contact.phoneE164 ?? lead.company.phoneE164,
        score: lead.qualification?.score ?? null,
        summary: lead.handoverSummary,
        stage: lead.stage,
        ownerEmail: lead.assignedTo?.email ?? null,
      });
      await this.prisma.crmLead.update({ where: { id: lead.id }, data: { externalCrmId: externalId, pushStatus: 'pushed', pushError: null } });
    } catch (err) {
      this.logger.warn(`CRM push failed for ${lead.id}: ${(err as Error).message}`);
      await this.prisma.crmLead.update({ where: { id: lead.id }, data: { pushStatus: 'failed', pushError: (err as Error).message.slice(0, 500) } });
    }
  }

  async updateStage(leadId: string, stage: CrmStageValue): Promise<void> {
    const lead = await this.prisma.crmLead.findUnique({ where: { id: leadId }, select: { externalCrmId: true } });
    const connector = await this.connector();
    if (!lead?.externalCrmId || !connector) return;
    try {
      await connector.updateStage(lead.externalCrmId, stage);
    } catch (err) {
      await this.prisma.crmLead.update({ where: { id: leadId }, data: { pushError: (err as Error).message.slice(0, 500) } });
    }
  }

  /** Worker: retries failed pushes. */
  async retryFailed(): Promise<number> {
    if (!(await this.connector())) return 0;
    const failed = await this.prisma.crmLead.findMany({ where: { pushStatus: 'failed', externalCrmId: null }, select: { id: true }, take: 50 });
    for (const l of failed) await this.push(l.id);
    return failed.length;
  }
}
