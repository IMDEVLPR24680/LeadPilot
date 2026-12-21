import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { IMPORT_COLUMNS, type ImportResult } from '@leadpilot/shared';
import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import { Readable } from 'node:stream';
import type { z } from 'zod';
import type { importLeadsSchema, LeadListItem } from '@leadpilot/shared';
import { AuditService } from '../audit/audit.service';
import { RequestContext } from '../common/context/request-context';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { BASE_PRISMA, PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { SecuritySettingsService } from '../security/security-settings.service';
import { dedupeHash, mergeLead, normaliseDomain, normaliseEmail, normaliseName, normalisePhone, normaliseWebsite } from './lead-normalise';

const DAY = 86_400_000;
const MAX_ROWS = 5000;
const IMPORT_SOURCE = 'CSV import';

/** Cells starting with these are run as formulas by spreadsheet apps (CSV injection). */
function safeCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

@Injectable()
export class LeadImportService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(BASE_PRISMA) private readonly base: PrismaClient,
    private readonly crypto: FieldCrypto,
    private readonly audit: AuditService,
    private readonly settings: SecuritySettingsService,
  ) {}

  async import(input: z.infer<typeof importLeadsSchema>): Promise<ImportResult> {
    let records: Record<string, string>[];
    try {
      records = parse(input.csv, {
        columns: (header: string[]) => header.map((h) => h.trim().toLowerCase()),
        skip_empty_lines: true,
        trim: true,
        bom: true,
        relax_column_count: true,
      });
    } catch (err) {
      throw new BadRequestException({ code: 'CSV_INVALID', message: `The file is not valid CSV: ${(err as Error).message}` });
    }
    if (!records.length) throw new BadRequestException({ code: 'CSV_EMPTY', message: 'The file has no rows' });
    if (records.length > MAX_ROWS) throw new BadRequestException({ code: 'CSV_TOO_LARGE', message: `Import at most ${MAX_ROWS} rows at a time` });
    if (!('name' in records[0]!)) {
      throw new BadRequestException({ code: 'CSV_NO_NAME', message: `The header row needs a "name" column. Known columns: ${IMPORT_COLUMNS.join(', ')}` });
    }

    const industries = await this.prisma.industry.findMany({ select: { id: true, name: true, slug: true } });
    const industryByKey = new Map<string, string>();
    for (const i of industries) {
      industryByKey.set(i.slug, i.id);
      industryByKey.set(i.name.toLowerCase(), i.id);
    }
    const source =
      (await this.prisma.source.findFirst({ where: { name: IMPORT_SOURCE } })) ??
      (await this.prisma.source.create({ data: { name: IMPORT_SOURCE, type: 'import', connector: 'manual', status: 'active' } }));
    const { leadRetentionDays } = await this.settings.get();
    const result: ImportResult = { created: 0, updated: 0, rejected: [] };

    for (const [i, r] of records.entries()) {
      const row = i + 2; // header is row 1
      const name = (r.name ?? '').replace(/\s+/g, ' ').trim();
      const normalizedName = normaliseName(name);
      if (!normalizedName) {
        result.rejected.push({ row, reason: 'Missing name' });
        continue;
      }
      const country = (r.country ?? '').trim().toUpperCase() || input.defaultCountry || null;
      if (country && !/^[A-Z]{2}$/.test(country)) {
        result.rejected.push({ row, reason: 'Country must be a two-letter code such as PK' });
        continue;
      }
      const website = r.website ? normaliseWebsite(r.website) : null;
      if (r.website && !website) {
        result.rejected.push({ row, reason: 'Website is not a valid address' });
        continue;
      }
      const email = r.email ? normaliseEmail(r.email) : null;
      if (r.email && !email) {
        result.rejected.push({ row, reason: 'Email is not valid' });
        continue;
      }
      const phone = r.phone ? normalisePhone(r.phone, country) : null;
      if (r.phone && !phone) {
        result.rejected.push({ row, reason: 'Phone is not valid for the country' });
        continue;
      }
      let industryId: string | null = null;
      if (r.industry) {
        industryId = industryByKey.get(r.industry.trim().toLowerCase()) ?? null;
        if (!industryId) {
          result.rejected.push({ row, reason: `Unknown industry "${r.industry}"` });
          continue;
        }
      }
      const city = r.city?.trim() || null;
      const domain = normaliseDomain(website);
      const hash = dedupeHash({ domain, normalizedName, phoneE164: phone, city });

      const existing = await this.prisma.company.findUnique({ where: { dedupeHash: hash } });
      if (existing) {
        const changes = mergeLead(existing, { name, website, email, phoneE164: phone, city, country }, existing.editedFields);
        const data: Record<string, unknown> = { ...changes };
        if (changes.name) data.normalizedName = normaliseName(changes.name);
        if (changes.email) data.emailHash = this.crypto.blindIndex(changes.email);
        if (changes.phoneE164) data.phoneHash = this.crypto.blindIndex(changes.phoneE164);
        if (industryId && existing.categoryMethod !== 'manual' && existing.industryId !== industryId) {
          Object.assign(data, { industryId, industryConfidence: 1, categoryMethod: 'import', categoryReason: 'From CSV import', reviewReason: null });
          if (existing.status === 'review') data.status = 'new';
        }
        if (Object.keys(data).length) {
          await this.prisma.company.update({ where: { id: existing.id }, data });
          result.updated++;
        }
        continue;
      }
      const now = new Date();
      await this.prisma.company.create({
        data: {
          name,
          normalizedName,
          website,
          domain,
          email,
          emailHash: email ? this.crypto.blindIndex(email) : null,
          phoneE164: phone,
          phoneHash: phone ? this.crypto.blindIndex(phone) : null,
          city,
          country,
          industryId,
          industryConfidence: industryId ? 1 : null,
          categoryMethod: industryId ? 'import' : null,
          categoryReason: industryId ? 'From CSV import' : null,
          status: industryId ? 'new' : 'review',
          reviewReason: industryId ? null : 'No industry',
          sourceId: source.id,
          sourceType: 'import',
          sourceUrl: `import:${input.sourceDescription}`.slice(0, 2048),
          lawfulBasis: input.lawfulBasis,
          dedupeHash: hash,
          collectedAt: now,
          lastSeenAt: now,
          retentionUntil: new Date(now.getTime() + leadRetentionDays * DAY),
        },
      });
      result.created++;
    }
    await this.audit.record({
      action: 'lead.import',
      entity: 'Company',
      after: { created: result.created, updated: result.updated, rejected: result.rejected.length, source: input.sourceDescription },
    });
    return result;
  }

  /** Streams the CSV a page at a time; the audit row records how many leads left. */
  exportCsv(pages: AsyncIterable<LeadListItem[]>): Readable {
    const toCsv = (rows: LeadListItem[], header: boolean) =>
      stringify(
        rows.map((r) => [
        r.name,
        r.website,
        r.email,
        r.phone,
        r.city,
        r.country,
        r.industry?.name ?? '',
        r.industryConfidence ?? '',
        r.status,
        r.source?.name ?? '',
        r.collectedAt,
        ].map((v) => safeCell(v))),
        { header, columns: ['name', 'website', 'email', 'phone', 'city', 'country', 'industry', 'confidence', 'status', 'source', 'collected_at'] },
      );
    const audit = this.audit;
    // The stream is read after the handler returns: keep the request's actor for the audit row.
    const ctx = RequestContext.get();
    async function* lines(): AsyncGenerator<string> {
      let count = 0;
      for await (const rows of pages) {
        yield toCsv(rows, count === 0);
        count += rows.length;
      }
      if (count === 0) yield toCsv([], true);
      const record = () => audit.record({ action: 'lead.export', entity: 'Company', after: { count } });
      await (ctx ? RequestContext.run(ctx, record) : record());
    }
    return Readable.from(lines());
  }

  /** The industry slugs, for the import help text. */
  async industrySlugs(): Promise<string[]> {
    return (await this.base.industry.findMany({ where: { active: true }, select: { slug: true } })).map((i) => i.slug);
  }
}
