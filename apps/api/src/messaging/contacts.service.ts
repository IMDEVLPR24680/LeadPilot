import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Contact, Prisma } from '@prisma/client';
import type { ContactInput, LeadDetail } from '@leadpilot/shared';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { LeadsService } from '../leads/leads.service';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import type { AuthUser } from '../rbac/decorators';
import { SuppressionService } from './suppression.service';

/** People at a company, with their consent per channel. Opt-ins always record where they came from. */
@Injectable()
export class ContactsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly crypto: FieldCrypto,
    private readonly leads: LeadsService,
    private readonly suppression: SuppressionService,
  ) {}

  private data(input: Partial<ContactInput>, before?: Contact): Prisma.ContactUncheckedUpdateInput {
    const now = new Date();
    const data: Prisma.ContactUncheckedUpdateInput = {
      name: input.name,
      role: input.role,
      ...(input.email !== undefined ? { email: input.email, emailHash: input.email ? this.crypto.blindIndex(input.email) : null } : {}),
      ...(input.phoneE164 !== undefined ? { phoneE164: input.phoneE164, phoneHash: input.phoneE164 ? this.crypto.blindIndex(input.phoneE164) : null } : {}),
    };
    if (input.optInStatus !== undefined && input.optInStatus !== before?.optInStatus) Object.assign(data, { optInStatus: input.optInStatus, optInSource: input.optInSource ?? null, optInAt: now });
    else if (input.optInSource !== undefined) data.optInSource = input.optInSource;
    if (input.waOptInStatus !== undefined && input.waOptInStatus !== before?.waOptInStatus) Object.assign(data, { waOptInStatus: input.waOptInStatus, waOptInSource: input.waOptInSource ?? null, waOptInAt: now });
    else if (input.waOptInSource !== undefined) data.waOptInSource = input.waOptInSource;
    return data;
  }

  /** Someone on the suppression list can't be marked as opted in here: remove the entry first. */
  private async guardOptIn(input: Partial<ContactInput>, addresses: { email: string | null; phoneE164: string | null }) {
    if ((input.optInStatus === 'opted_in' || input.waOptInStatus === 'opted_in') && (await this.suppression.isContactSuppressed(addresses))) {
      throw new ConflictException({ code: 'CONTACT_SUPPRESSED', message: 'This person is on the suppression list. Remove the entry first, if they really asked to hear from you again.' });
    }
  }

  async create(user: AuthUser, companyId: string, input: ContactInput): Promise<LeadDetail> {
    await this.leads.get(user, companyId);
    await this.guardOptIn(input, { email: input.email ?? null, phoneE164: input.phoneE164 ?? null });
    await this.prisma.contact.create({ data: { ...(this.data(input) as Prisma.ContactUncheckedCreateInput), companyId } });
    return this.leads.get(user, companyId);
  }

  private async contact(user: AuthUser, id: string): Promise<Contact> {
    const c = await this.prisma.contact.findUnique({ where: { id } });
    if (!c) throw new NotFoundException({ code: 'CONTACT_NOT_FOUND', message: 'Contact not found' });
    await this.leads.get(user, c.companyId); // scope check
    return c;
  }

  async update(user: AuthUser, id: string, input: Partial<ContactInput>): Promise<LeadDetail> {
    const c = await this.contact(user, id);
    await this.guardOptIn(input, { email: input.email !== undefined ? input.email : c.email, phoneE164: input.phoneE164 !== undefined ? input.phoneE164 : c.phoneE164 });
    await this.prisma.contact.update({ where: { id }, data: this.data(input, c) });
    if (input.optInStatus === 'opted_out' || input.waOptInStatus === 'opted_out') await this.suppression.suppressContact(id, 'manual', 'staff: contact asked to opt out');
    return this.leads.get(user, c.companyId);
  }

  async remove(user: AuthUser, id: string): Promise<LeadDetail> {
    const c = await this.contact(user, id);
    const used = await this.prisma.campaignRecipient.count({ where: { contactId: id } });
    if (used) throw new ConflictException({ code: 'CONTACT_IN_USE', message: 'This contact has been messaged, so the record is kept. Use a data-subject erasure to remove them.' });
    await this.prisma.contact.delete({ where: { id } });
    return this.leads.get(user, c.companyId);
  }
}
