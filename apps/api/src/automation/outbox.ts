import { Global, Inject, Injectable, Logger, Module } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { AutomationEventType } from '@leadpilot/shared';
import { BASE_PRISMA } from '../prisma/prisma.module';
import { writeEvent, type EventRefs } from './write-event';

export type { EventRefs };

/**
 * The rule engine's inbox (brief §6.5). Code that changes something calls `emit`; the
 * engine reads new rows every few seconds. Emitting never fails the caller.
 */
@Injectable()
export class AutomationOutbox {
  private readonly logger = new Logger(AutomationOutbox.name);

  constructor(@Inject(BASE_PRISMA) private readonly base: PrismaClient) {}

  async emit(type: AutomationEventType, refs: EventRefs): Promise<void> {
    try {
      if (!refs.companyId && refs.contactId) {
        const c = await this.base.contact.findUnique({ where: { id: refs.contactId }, select: { companyId: true } });
        refs = { ...refs, companyId: c?.companyId ?? null };
      }
      await writeEvent(this.base, type, refs);
    } catch (err) {
      this.logger.error(`Couldn't record ${type}: ${(err as Error).message}`);
    }
  }
}

@Global()
@Module({ providers: [AutomationOutbox], exports: [AutomationOutbox] })
export class OutboxModule {}
