import type { PrismaClient } from '@prisma/client';
import type { AutomationEventType } from '@leadpilot/shared';

export interface EventRefs {
  companyId?: string | null;
  contactId?: string | null;
  conversationId?: string | null;
  campaignId?: string | null;
  depth?: number;
}

/** Writes an event to the outbox. Used here and by the Prisma extension (lead events). */
export async function writeEvent(db: Pick<PrismaClient, 'automationEvent'>, type: AutomationEventType, refs: EventRefs): Promise<void> {
  await db.automationEvent.create({
    data: {
      type,
      companyId: refs.companyId ?? null,
      contactId: refs.contactId ?? null,
      conversationId: refs.conversationId ?? null,
      campaignId: refs.campaignId ?? null,
      depth: refs.depth ?? 0,
    },
  });
}
