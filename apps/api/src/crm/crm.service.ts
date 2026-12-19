import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  DEFAULT_WEIGHTS,
  type CrmLeadDetail,
  type CrmLeadItem,
  type CrmStageValue,
  type PlaybookWeights,
  type SendChannel,
} from '@leadpilot/shared';
import type { z } from 'zod';
import type { crmConnectorSchema, crmListQuerySchema } from '@leadpilot/shared';
import { toQualificationItem } from '../cro/qualification';
import { BASE_PRISMA, PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import type { AuthUser } from '../rbac/decorators';
import { createConnector } from './connector';
import { CrmPushService } from './crm-push.service';
import { HandoverService } from './handover.service';

const include = {
  company: { select: { id: true, name: true, city: true, country: true, industry: { select: { name: true } } } },
  contact: { select: { id: true, name: true, email: true, phoneE164: true, role: true } },
  qualification: true,
  assignedTo: { select: { id: true, name: true } },
} satisfies Prisma.CrmLeadInclude;

type Row = Prisma.CrmLeadGetPayload<{ include: typeof include }>;

@Injectable()
export class CrmService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(BASE_PRISMA) private readonly base: PrismaClient,
    private readonly push: CrmPushService,
    private readonly handover: HandoverService,
  ) {}

  /** Sales staff see only their own leads (brief 6.6); group scope adds their industries. */
  private async scope(user: AuthUser): Promise<Prisma.CrmLeadWhereInput> {
    const role = await this.base.role.findUnique({ where: { id: user.roleId }, select: { dataScope: true } });
    if (role?.dataScope === 'all') return {};
    if (role?.dataScope === 'group') {
      const groups = await this.base.userGroup.findMany({ where: { userId: user.id }, select: { group: { select: { industryId: true } } } });
      const ids = groups.map((g) => g.group.industryId).filter((x): x is string => !!x);
      return { OR: [{ assignedToId: user.id }, { company: { industryId: { in: ids } } }] };
    }
    return { assignedToId: user.id };
  }

  private async channels(conversationIds: (string | null)[]): Promise<Map<string, SendChannel>> {
    const ids = conversationIds.filter((x): x is string => !!x);
    const rows = ids.length ? await this.prisma.conversation.findMany({ where: { id: { in: ids } }, select: { id: true, channel: true } }) : [];
    return new Map(rows.map((r) => [r.id, r.channel as SendChannel]));
  }

  private item(r: Row, channels: Map<string, SendChannel>): CrmLeadItem {
    return {
      id: r.id,
      stage: r.stage,
      score: r.qualification?.score ?? null,
      company: { id: r.company.id, name: r.company.name, industry: r.company.industry?.name ?? null, city: r.company.city, country: r.company.country },
      contact: { id: r.contact.id, name: r.contact.name },
      channel: r.conversationId ? (channels.get(r.conversationId) ?? null) : null,
      assignedTo: r.assignedTo,
      externalCrmId: r.externalCrmId,
      pushStatus: r.pushStatus,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async list(user: AuthUser, q: z.infer<typeof crmListQuerySchema>) {
    const where: Prisma.CrmLeadWhereInput = {
      AND: [
        await this.scope(user),
        q.stage ? { stage: q.stage } : {},
        q.industryId ? { company: { industryId: q.industryId } } : {},
        q.assignedToId === 'none' ? { assignedToId: null } : q.assignedToId === 'me' ? { assignedToId: user.id } : q.assignedToId ? { assignedToId: q.assignedToId } : {},
        q.minScore !== undefined ? { qualification: { score: { gte: q.minScore } } } : {},
        q.search ? { company: { name: { contains: q.search, mode: 'insensitive' } } } : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.prisma.crmLead.findMany({ where, include, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.crmLead.count({ where }),
    ]);
    const channels = await this.channels(rows.map((r) => r.conversationId));
    return { items: rows.map((r) => this.item(r, channels)), total, page: q.page, pageSize: q.pageSize };
  }

  private async row(user: AuthUser, id: string): Promise<Row> {
    const r = await this.prisma.crmLead.findFirst({ where: { AND: [await this.scope(user), { id }] }, include });
    if (!r) throw new NotFoundException({ code: 'CRM_LEAD_NOT_FOUND', message: 'Qualified lead not found' });
    return r;
  }

  async get(user: AuthUser, id: string): Promise<CrmLeadDetail> {
    const r = await this.row(user, id);
    const channels = await this.channels([r.conversationId]);
    const settings = await this.prisma.croSettings.findUnique({ where: { id: 1 }, select: { weights: true } });
    const notes = await this.prisma.crmNote.findMany({ where: { crmLeadId: id }, orderBy: { createdAt: 'desc' }, include: { author: { select: { id: true, name: true } } } });
    return {
      ...this.item(r, channels),
      handoverSummary: r.handoverSummary,
      conversationId: r.conversationId,
      qualification: r.qualification ? toQualificationItem(r.qualification, (settings?.weights as PlaybookWeights | undefined) ?? DEFAULT_WEIGHTS) : null,
      contactDetails: { email: r.contact.email, phone: r.contact.phoneE164, role: r.contact.role },
      notes: notes.map((n) => ({ id: n.id, body: n.body, author: n.author, createdAt: n.createdAt.toISOString() })),
      pushError: r.pushError,
      assignedAt: r.assignedAt?.toISOString() ?? null,
    };
  }

  async setStage(user: AuthUser, id: string, stage: CrmStageValue): Promise<CrmLeadDetail> {
    const r = await this.row(user, id);
    if (r.stage !== stage) {
      await this.prisma.crmLead.update({ where: { id }, data: { stage } });
      if (stage === 'won') await this.prisma.company.update({ where: { id: r.companyId }, data: { status: 'customer' } });
      await this.push.updateStage(id, stage);
    }
    return this.get(user, id);
  }

  async addNote(user: AuthUser, id: string, body: string): Promise<CrmLeadDetail> {
    await this.row(user, id);
    await this.prisma.crmNote.create({ data: { crmLeadId: id, authorId: user.id, body } });
    return this.get(user, id);
  }

  async assign(user: AuthUser, id: string, userId: string | null): Promise<CrmLeadDetail> {
    const r = await this.row(user, id);
    let target: { id: string; name: string; email: string } | null = null;
    if (userId) {
      target = await this.prisma.user.findFirst({
        where: { id: userId, status: 'active', deletedAt: null, role: { permissions: { some: { permission: { key: 'crm:read' } } } } },
        select: { id: true, name: true, email: true },
      });
      if (!target) throw new BadRequestException({ code: 'ASSIGNEE_INVALID', message: 'Choose an active user who can see qualified leads' });
    }
    if (r.assignedToId === userId) return this.get(user, id);
    const lead = await this.prisma.crmLead.update({ where: { id }, data: { assignedToId: userId, assignedAt: userId ? new Date() : null } });
    if (r.conversationId) await this.prisma.conversation.update({ where: { id: r.conversationId }, data: { assignedUserId: userId } });
    if (target && target.id !== user.id) await this.handover.notifyAssignee(lead, target, r.company.name, r.qualification, r.handoverSummary);
    return this.get(user, id);
  }

  /** People a lead can be assigned to. */
  async assignees() {
    return this.prisma.user.findMany({
      where: { status: 'active', deletedAt: null, role: { permissions: { some: { permission: { key: 'crm:read' } } } } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  async connectorSettings(): Promise<{ kind: string; active: boolean }> {
    const row = await this.prisma.crmConnector.findFirst({ where: { active: true }, orderBy: { updatedAt: 'desc' } });
    return { kind: row?.kind ?? 'none', active: !!row };
  }

  async setConnector(input: z.infer<typeof crmConnectorSchema>) {
    await this.prisma.crmConnector.updateMany({ where: { active: true }, data: { active: false } });
    if (input.kind !== 'none') {
      await this.prisma.crmConnector.create({ data: { kind: input.kind, config: input.config ? JSON.stringify(input.config) : null } });
      await this.push.retryFailed();
    }
    return this.connectorSettings();
  }

  async verifyConnector() {
    const s = await this.connectorSettings();
    const c = createConnector(s.kind);
    return c ? c.verify() : { ok: false, detail: 'No CRM connector is set up: leads stay in LeadPilot only' };
  }

  /** Push leads that aren't in the external CRM yet (button on the lead). */
  async pushNow(user: AuthUser, id: string): Promise<CrmLeadDetail> {
    await this.row(user, id);
    await this.push.push(id);
    return this.get(user, id);
  }
}
