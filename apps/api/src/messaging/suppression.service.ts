import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { SendChannel, SuppressionItem } from '@leadpilot/shared';
import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { AuditService } from '../audit/audit.service';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';

export type SuppressReason = 'unsubscribe' | 'bounce' | 'complaint' | 'stop_keyword' | 'dsr_delete' | 'manual';

interface ContactAddresses {
  id: string;
  email: string | null;
  phoneE164: string | null;
}

/**
 * The global suppression list. Every send checks it right before the provider call.
 * Opting out on any channel suppresses every address the contact has, on every channel.
 */
@Injectable()
export class SuppressionService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly crypto: FieldCrypto,
    private readonly audit: AuditService,
  ) {}

  hash(value: string): string {
    return this.crypto.blindIndex(value);
  }

  async isSuppressed(channel: SendChannel, address: string): Promise<boolean> {
    const row = await this.prisma.suppressionEntry.findUnique({
      where: { channel_valueHash: { channel, valueHash: this.hash(address) } },
      select: { id: true },
    });
    return !!row;
  }

  /** Any entry for any of these addresses, on any channel. */
  async isContactSuppressed(c: { email: string | null; phoneE164: string | null }): Promise<boolean> {
    const hashes = [c.email, c.phoneE164].filter((v): v is string => !!v).map((v) => this.hash(v));
    if (!hashes.length) return false;
    return (await this.prisma.suppressionEntry.count({ where: { valueHash: { in: hashes } } })) > 0;
  }

  async suppressAddress(channel: SendChannel, address: string, reason: SuppressReason, source: string, contactId?: string | null): Promise<void> {
    const valueHash = this.hash(address);
    await this.prisma.suppressionEntry.upsert({
      where: { channel_valueHash: { channel, valueHash } },
      create: { channel, valueHash, reason, source, contactId: contactId ?? null },
      update: {},
    });
  }

  /**
   * Opt-out on every channel: each address the contact (and, for a general contact, its
   * company) has goes on the list for email and WhatsApp, and both consents become opted_out.
   */
  async suppressContact(contactId: string, reason: SuppressReason, source: string): Promise<void> {
    const contact = await this.prisma.contact.findUnique({
      where: { id: contactId },
      select: { id: true, email: true, phoneE164: true, isGeneral: true, company: { select: { email: true, phoneE164: true } } },
    });
    if (!contact) return;
    const addresses = new Set([contact.email, contact.phoneE164, ...(contact.isGeneral ? [contact.company.email, contact.company.phoneE164] : [])].filter((v): v is string => !!v));
    for (const address of addresses) {
      for (const channel of ['email', 'whatsapp'] as const) await this.suppressAddress(channel, address, reason, source, contact.id);
    }
    await this.prisma.contact.update({
      where: { id: contact.id },
      data: { optInStatus: 'opted_out', waOptInStatus: 'opted_out', optInSource: source, waOptInSource: source, optInAt: new Date(), waOptInAt: new Date() },
    });
    await this.prisma.conversation.updateMany({ where: { contactId: contact.id, status: { in: ['open', 'escalated'] } }, data: { status: 'opted_out' } });
    await this.audit.record({ action: 'suppression.contact', entity: 'Contact', entityId: contact.id, after: { reason, source, addresses: addresses.size } });
  }

  async list(q: { page: number; pageSize: number; channel?: SendChannel; search?: string }) {
    const where: Prisma.SuppressionEntryWhereInput = {
      ...(q.channel ? { channel: q.channel } : {}),
      // Values are only stored hashed, so search is an exact match on the address.
      ...(q.search ? { valueHash: this.hash(this.normalise(q.search)) } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.suppressionEntry.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: { contact: { select: { id: true, name: true, company: { select: { name: true } } } } },
      }),
      this.prisma.suppressionEntry.count({ where }),
    ]);
    const items: SuppressionItem[] = rows.map((r) => ({
      id: r.id,
      channel: r.channel as SendChannel,
      reason: r.reason,
      source: r.source,
      contact: r.contact ? { id: r.contact.id, name: r.contact.name, companyName: r.contact.company.name } : null,
      createdAt: r.createdAt.toISOString(),
    }));
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  /** An email goes on the email list, a phone number on the WhatsApp list. */
  normalise(value: string, country?: string): string {
    const v = value.trim();
    if (v.includes('@')) return v.toLowerCase();
    const phone = parsePhoneNumberFromString(v, country as CountryCode | undefined);
    if (!phone?.isValid()) throw new BadRequestException({ code: 'SUPPRESSION_VALUE_INVALID', message: 'Enter an email address or a phone number with its country code' });
    return phone.number;
  }

  async add(input: { value: string; country?: string; note?: string }): Promise<{ added: number }> {
    const value = this.normalise(input.value, input.country);
    const channels: SendChannel[] = value.includes('@') ? ['email'] : ['whatsapp'];
    // Link it to a matching contact so their consent shows opted out too.
    const contact = await this.prisma.contact.findFirst({ where: value.includes('@') ? { emailHash: this.hash(value) } : { phoneHash: this.hash(value) }, select: { id: true } });
    for (const channel of channels) await this.suppressAddress(channel, value, 'manual', `admin${input.note ? `: ${input.note}` : ''}`, contact?.id);
    if (contact) await this.suppressContact(contact.id, 'manual', 'admin');
    return { added: channels.length };
  }

  async remove(id: string): Promise<void> {
    const row = await this.prisma.suppressionEntry.findUnique({ where: { id } });
    if (!row) throw new NotFoundException({ code: 'SUPPRESSION_NOT_FOUND', message: 'Entry not found' });
    if (row.reason === 'dsr_delete') {
      throw new BadRequestException({ code: 'SUPPRESSION_DSR', message: 'This entry records an erasure request and can’t be removed' });
    }
    await this.prisma.suppressionEntry.delete({ where: { id } });
  }

  /** For callers holding a contact row. */
  addressesOf(c: ContactAddresses): string[] {
    return [c.email, c.phoneE164].filter((v): v is string => !!v);
  }
}
