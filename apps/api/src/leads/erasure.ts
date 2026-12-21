import type { Prisma } from '@prisma/client';

type Count = Promise<{ count: number }>;
type ByContact = { deleteMany(args: { where: { contactId: { in: string[] } } }): Count };
/** Just the calls an erasure makes, so a transaction of the app's extended client and a plain client both fit. */
interface ErasureClient {
  contact: {
    findMany(args: { where: Prisma.ContactWhereInput; select: { id: true } }): Promise<{ id: string }[]>;
    deleteMany(args: { where: { id: { in: string[] } } }): Count;
  };
  conversation: ByContact;
  crmLead: ByContact;
  campaignRecipient: ByContact;
}

export interface ErasedContacts {
  contactsDeleted: number;
  conversationsDeleted: number;
  crmLeadsDeleted: number;
  recipientsDeleted: number;
}

/**
 * Deletes the matching contacts and everything that holds their data: CRM leads (and their
 * notes), conversations (and their messages and qualifications) and campaign recipient rows.
 * Without this, anyone who had been contacted could not be erased (P6: the foreign keys
 * refused the delete). Campaign totals drop by the erased recipients. Run inside a transaction.
 */
export async function eraseContacts(db: ErasureClient, where: Prisma.ContactWhereInput): Promise<ErasedContacts> {
  const ids = (await db.contact.findMany({ where, select: { id: true } })).map((c) => c.id);
  if (!ids.length) return { contactsDeleted: 0, conversationsDeleted: 0, crmLeadsDeleted: 0, recipientsDeleted: 0 };
  const crmLeads = await db.crmLead.deleteMany({ where: { contactId: { in: ids } } });
  const conversations = await db.conversation.deleteMany({ where: { contactId: { in: ids } } });
  const recipients = await db.campaignRecipient.deleteMany({ where: { contactId: { in: ids } } });
  const contacts = await db.contact.deleteMany({ where: { id: { in: ids } } });
  return { contactsDeleted: contacts.count, conversationsDeleted: conversations.count, crmLeadsDeleted: crmLeads.count, recipientsDeleted: recipients.count };
}
