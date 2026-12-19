import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import type { AuditLogItem } from '@leadpilot/shared';
import { auditQuerySchema } from '@leadpilot/shared';
import type { z } from 'zod';
import { BASE_PRISMA } from '../prisma/prisma.module';
import { RequestContext } from '../common/context/request-context';
import { redactForAudit } from '../prisma/prisma.extension';

export interface AuditEvent {
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  /** Overrides the actor from the request context (e.g. a failed login has no actor yet). */
  actor?: { type: 'user' | 'system' | 'agent' | 'webhook'; id?: string | null };
}

/** Explicit audit events (login, 2FA, token reuse, permission sets) and the audit log query API. */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(@Inject(BASE_PRISMA) private readonly prisma: PrismaClient) {}

  async record(event: AuditEvent): Promise<void> {
    const ctx = RequestContext.get();
    const actor = event.actor ?? ctx?.actor ?? { type: 'system' as const };
    try {
      await this.prisma.auditLog.create({
        data: {
          actorType: actor.type,
          actorId: actor.id ?? null,
          action: event.action,
          entity: event.entity,
          entityId: event.entityId ?? null,
          beforeJson: redactForAudit(event.entity, event.before),
          afterJson: redactForAudit(event.entity, event.after),
          ip: ctx?.ip ?? null,
          requestId: ctx?.requestId ?? null,
        },
      });
    } catch (err) {
      this.logger.error({ err, action: event.action }, 'Failed to write audit event');
    }
  }

  async list(query: z.infer<typeof auditQuerySchema>): Promise<{ items: AuditLogItem[]; nextCursor: string | null }> {
    const where: Prisma.AuditLogWhereInput = {
      ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(query.entity ? { entity: query.entity } : {}),
      ...(query.entityId ? { entityId: query.entityId } : {}),
      ...(query.action ? { action: query.action } : {}),
      ...(query.from || query.to ? { createdAt: { gte: query.from, lte: query.to } } : {}),
      ...(query.cursor ? { id: { lt: query.cursor } } : {}),
    };
    const rows = await this.prisma.auditLog.findMany({
      where,
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);

    const actorIds = [...new Set(page.map((r) => r.actorId).filter((x): x is string => !!x))];
    const users = actorIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } })
      : [];
    const names = new Map(users.map((u) => [u.id, u.name]));

    return {
      items: page.map((r) => ({
        id: r.id.toString(),
        actorType: r.actorType,
        actorId: r.actorId,
        actorName: r.actorId ? (names.get(r.actorId) ?? null) : null,
        action: r.action,
        entity: r.entity,
        entityId: r.entityId,
        beforeJson: r.beforeJson,
        afterJson: r.afterJson,
        ip: r.ip,
        requestId: r.requestId,
        createdAt: r.createdAt.toISOString(),
      })),
      nextCursor: rows.length > query.limit ? (page[page.length - 1]?.id.toString() ?? null) : null,
    };
  }
}
