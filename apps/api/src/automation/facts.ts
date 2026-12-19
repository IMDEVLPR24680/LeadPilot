import type { AutomationFacts } from '@leadpilot/shared';
import type { AppPrismaClient } from '../prisma/prisma.extension';

export interface Subject {
  companyId: string | null;
  contactId: string | null;
  conversationId: string | null;
  campaignId: string | null;
}

/**
 * Fills in what an event didn't say (the contact from the company, the latest
 * conversation from the contact) and loads the facts conditions are checked against.
 */
export async function loadSubject(prisma: AppPrismaClient, refs: Partial<Subject>, now = new Date()): Promise<{ subject: Subject; facts: AutomationFacts } | null> {
  const conversationId = refs.conversationId ?? null;
  let { companyId = null, contactId = null, campaignId = null } = refs;
  const conversation = conversationId ? await prisma.conversation.findUnique({ where: { id: conversationId } }) : null;
  if (conversation) {
    contactId ??= conversation.contactId;
    campaignId ??= conversation.campaignId;
  }
  const contact = contactId
    ? await prisma.contact.findUnique({ where: { id: contactId } })
    : companyId
      ? await prisma.contact.findFirst({ where: { companyId }, orderBy: [{ isGeneral: 'asc' }, { createdAt: 'asc' }] })
      : null;
  companyId ??= contact?.companyId ?? null;
  if (!companyId) return null;
  const company = await prisma.company.findUnique({ where: { id: companyId } });
  if (!company) return null;
  const conv =
    conversation ?? (contact ? await prisma.conversation.findFirst({ where: { contactId: contact.id }, orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }] }) : null);
  const [qualification, crmLead] = await Promise.all([
    conv ? prisma.qualification.findFirst({ where: { conversationId: conv.id }, orderBy: { qualifiedAt: 'desc' }, select: { score: true } }) : null,
    prisma.crmLead.findFirst({ where: { companyId }, orderBy: { createdAt: 'desc' }, select: { stage: true } }),
  ]);
  return {
    subject: { companyId, contactId: contact?.id ?? null, conversationId: conv?.id ?? null, campaignId: campaignId ?? conv?.campaignId ?? null },
    facts: {
      industry: company.industryId,
      country: company.country,
      city: company.city,
      lead_status: company.status,
      tags: company.tags ?? [],
      source: company.sourceId,
      channel: conv?.channel ?? null,
      campaign: campaignId ?? conv?.campaignId ?? null,
      conversation_status: conv?.status ?? null,
      score: qualification?.score ?? null,
      crm_stage: crmLead?.stage ?? null,
      wa_opt_in: contact?.waOptInStatus ?? null,
      has_email: !!(contact?.email ?? company.email),
      has_phone: !!(contact?.phoneE164 ?? company.phoneE164),
      unanswered_followups: conv?.unansweredFollowups ?? 0,
      days_since_created: Math.floor((now.getTime() - company.createdAt.getTime()) / 86_400_000),
    },
  };
}
