import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PrivacyRequest } from '@leadpilot/shared';
import { AuditService } from '../audit/audit.service';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { eraseContacts } from './erasure';
import { normaliseEmail, normalisePhone } from './lead-normalise';

/**
 * Data-subject requests (GDPR art. 15 and 17). Matching is by blind index
 * because email and phone are encrypted at rest.
 */
@Injectable()
export class PrivacyService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly crypto: FieldCrypto,
    private readonly audit: AuditService,
  ) {}

  private keys(req: PrivacyRequest): { emailHash: string | null; phoneHash: string | null } {
    const email = req.email ? normaliseEmail(req.email) : null;
    const phone = req.phone ? normalisePhone(req.phone, req.country) : null;
    if (req.phone && !phone) throw new BadRequestException({ code: 'PHONE_INVALID', message: 'That phone number is not valid; include the country code' });
    return { emailHash: email ? this.crypto.blindIndex(email) : null, phoneHash: phone ? this.crypto.blindIndex(phone) : null };
  }

  private match(k: { emailHash: string | null; phoneHash: string | null }) {
    const or: { emailHash?: string; phoneHash?: string }[] = [];
    if (k.emailHash) or.push({ emailHash: k.emailHash });
    if (k.phoneHash) or.push({ phoneHash: k.phoneHash });
    return or;
  }

  /** Everything held about the person: companies where they are the listed contact, and contact records. */
  async export(req: PrivacyRequest) {
    const k = this.keys(req);
    const or = this.match(k);
    const [companies, contacts, suppressed] = await Promise.all([
      this.prisma.company.findMany({
        where: { OR: or as Prisma.CompanyWhereInput[] },
        include: { industry: { select: { name: true } }, source: { select: { name: true } } },
      }),
      this.prisma.contact.findMany({ where: { OR: or as Prisma.ContactWhereInput[] }, include: { company: { select: { name: true } } } }),
      this.prisma.suppressionEntry.findMany({ where: { valueHash: { in: [k.emailHash, k.phoneHash].filter((x): x is string => !!x) } } }),
    ]);
    await this.audit.record({ action: 'privacy.export', entity: 'DataSubject', after: { companies: companies.length, contacts: contacts.length } });
    return {
      generatedAt: new Date().toISOString(),
      companies: companies.map((c) => ({
        name: c.name,
        website: c.website,
        email: c.email,
        phone: c.phoneE164,
        city: c.city,
        country: c.country,
        industry: c.industry?.name ?? null,
        source: c.source?.name ?? null,
        sourceUrl: c.sourceUrl,
        sourceType: c.sourceType,
        lawfulBasis: c.lawfulBasis,
        collectedAt: c.collectedAt.toISOString(),
      })),
      contacts: contacts.map((c) => ({ company: c.company.name, name: c.name, role: c.role, email: c.email, phone: c.phoneE164, optInStatus: c.optInStatus })),
      suppression: suppressed.map((s) => ({ channel: s.channel, reason: s.reason, since: s.createdAt.toISOString() })),
    };
  }

  /**
   * Erasure: deletes the person's contact records with their conversations, messages, CRM
   * leads and campaign recipient rows (eraseContacts), clears their email or phone from company
   * records, and adds them to the suppression list so no channel ever contacts them again (the
   * hash holds no readable data). All or nothing.
   */
  async erase(req: PrivacyRequest) {
    const k = this.keys(req);
    const or = this.match(k);
    const entries = [
      ...(k.emailHash ? [{ channel: 'email' as const, valueHash: k.emailHash }] : []),
      ...(k.phoneHash ? [{ channel: 'whatsapp' as const, valueHash: k.phoneHash }] : []),
    ];
    const result = await this.prisma.$transaction(async (tx) => {
      const erased = await eraseContacts(tx, { OR: or as Prisma.ContactWhereInput[] });
      let companiesCleared = 0;
      if (k.emailHash) companiesCleared += (await tx.company.updateMany({ where: { emailHash: k.emailHash }, data: { email: null, emailHash: null } })).count;
      if (k.phoneHash) companiesCleared += (await tx.company.updateMany({ where: { phoneHash: k.phoneHash }, data: { phoneE164: null, phoneHash: null } })).count;
      for (const e of entries) {
        await tx.suppressionEntry.upsert({ where: { channel_valueHash: e }, create: { ...e, reason: 'dsr_delete' }, update: { reason: 'dsr_delete' } });
      }
      return { ...erased, companiesCleared, suppressed: entries.length };
    });
    await this.audit.record({ action: 'privacy.erase', entity: 'DataSubject', after: result });
    return result;
  }
}
