import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { type Company, type Prisma, PrismaClient } from '@prisma/client';
import {
  CATEGORY_REVIEW_THRESHOLD,
  type IngestBatch,
  type IngestListing,
  type IngestResult,
} from '@leadpilot/shared';
import { AuditService } from '../audit/audit.service';
import { FieldCrypto } from '../common/crypto/field-crypto';
import {
  dedupeHash,
  mergeLead,
  normaliseDomain,
  normaliseName,
  normalisePhone,
  normaliseWebsite,
  pickEmail,
  type MergeValues,
} from '../leads/lead-normalise';
import { BASE_PRISMA, PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { SecuritySettingsService } from '../security/security-settings.service';

const DAY = 86_400_000;
/** Categories an admin set (or imported) are never replaced by a crawl. */
const LOCKED_METHODS = new Set(['manual', 'import']);
/** Leads past these statuses have been worked on; a crawl doesn't move them back to review. */
const AUTO_STATUSES = new Set(['new', 'review']);

interface Prepared {
  name: string;
  normalizedName: string;
  website: string | null;
  domain: string | null;
  email: string | null;
  phoneE164: string | null;
  city: string | null;
  country: string | null;
  hash: string;
  industryId: string | null;
  confidence: number;
  review: boolean;
  reviewReason: string | null;
}

/**
 * Extractor → database. The API is the only writer, so every lead gets the
 * same normalisation, dedupe hash, PII encryption and audit trail whether it
 * came from a crawl, an import or an edit.
 */
@Injectable()
export class IngestService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(BASE_PRISMA) private readonly base: PrismaClient,
    private readonly crypto: FieldCrypto,
    private readonly audit: AuditService,
    private readonly settings: SecuritySettingsService,
  ) {}

  async ingest(batch: IngestBatch): Promise<IngestResult> {
    const job = await this.prisma.extractionJob.findUnique({ where: { id: batch.jobId }, include: { source: true } });
    if (!job) throw new NotFoundException({ code: 'JOB_NOT_FOUND', message: 'Job not found' });
    if (job.status === 'cancelled') throw new ConflictException({ code: 'JOB_CANCELLED', message: 'The job was cancelled' });

    const industries = new Map(
      (await this.prisma.industry.findMany({ select: { id: true, slug: true } })).map((i) => [i.slug, i.id]),
    );
    const { leadRetentionDays } = await this.settings.get();
    const result: IngestResult = { created: 0, updated: 0, unchanged: 0, review: 0, rejected: [] };

    for (const [index, listing] of batch.listings.entries()) {
      const prepared = this.prepare(listing, industries);
      if (!prepared) {
        result.rejected.push({ index, reason: 'No usable company name' });
        continue;
      }
      let existing: Company | null = null;
      if (listing.placeId) existing = await this.prisma.company.findUnique({ where: { placeId: listing.placeId } });
      existing ??= await this.prisma.company.findUnique({ where: { dedupeHash: prepared.hash } });

      if (!existing) {
        const now = new Date();
        await this.prisma.company.create({
          data: {
            name: prepared.name,
            normalizedName: prepared.normalizedName,
            website: prepared.website,
            domain: prepared.domain,
            email: prepared.email,
            emailHash: prepared.email ? this.crypto.blindIndex(prepared.email) : null,
            phoneE164: prepared.phoneE164,
            phoneHash: prepared.phoneE164 ? this.crypto.blindIndex(prepared.phoneE164) : null,
            city: prepared.city,
            country: prepared.country,
            industryId: prepared.industryId,
            industryConfidence: prepared.confidence,
            categoryMethod: listing.categoryMethod,
            categoryReason: listing.categoryReason ?? null,
            status: prepared.review ? 'review' : 'new',
            reviewReason: prepared.reviewReason,
            placeId: listing.placeId ?? null,
            contentHash: listing.contentHash ?? null,
            sourceId: job.sourceId,
            sourceType: job.source.type,
            sourceUrl: listing.sourceUrl,
            lawfulBasis: 'legitimate_interest',
            dedupeHash: prepared.hash,
            collectedAt: now,
            lastSeenAt: now,
            retentionUntil: new Date(now.getTime() + leadRetentionDays * DAY),
          },
        });
        result.created++;
        if (prepared.review) result.review++;
        continue;
      }

      const outcome = await this.merge(existing, listing, prepared, batch.jobId);
      result[outcome]++;
      if (outcome === 'updated' && this.endsInReview(existing, prepared)) result.review++;
    }
    return result;
  }

  /** Whether a merged lead sits in the review queue afterwards. */
  private endsInReview(existing: Company, p: Prepared): boolean {
    const auto = !LOCKED_METHODS.has(existing.categoryMethod ?? '') && AUTO_STATUSES.has(existing.status);
    return auto ? p.review : existing.status === 'review';
  }

  private prepare(l: IngestListing, industries: Map<string, string>): Prepared | null {
    const name = l.name.replace(/\s+/g, ' ').trim();
    const normalizedName = normaliseName(name);
    if (!normalizedName) return null;
    const website = normaliseWebsite(l.website ?? null);
    // Only the company's own website identifies it; a directory page (sourceUrl) lists many companies.
    const domain = normaliseDomain(website);
    const phoneE164 = l.phones.map((p) => normalisePhone(p, l.country)).find((p): p is string => !!p) ?? null;
    const email = pickEmail(l.emails, domain);
    const city = l.city?.trim() || null;
    const country = l.country ?? null;
    const industryId = l.industrySlug ? (industries.get(l.industrySlug) ?? null) : null;
    const confidence = Math.round(l.industryConfidence * 1000) / 1000;
    const lowConfidence = confidence < CATEGORY_REVIEW_THRESHOLD;
    const review = lowConfidence || !industryId;
    const reviewReason = !review
      ? null
      : !industryId
        ? 'No matching industry'
        : `Low categorisation confidence (${confidence.toFixed(2)})`;
    return {
      name,
      normalizedName,
      website,
      domain,
      email,
      phoneE164,
      city,
      country,
      hash: dedupeHash({ domain, normalizedName, phoneE164, city }),
      industryId,
      confidence,
      review,
      reviewReason,
    };
  }

  private async merge(existing: Company, l: IngestListing, p: Prepared, jobId: string): Promise<'updated' | 'unchanged'> {
    const now = new Date();
    const sameContent = !!existing.contentHash && existing.contentHash === l.contentHash;
    const fill: Prisma.CompanyUpdateInput = {};
    if (!existing.placeId && l.placeId) fill.placeId = l.placeId;

    if (sameContent) {
      // Unchanged since the last crawl: note that we saw it, without an audit row per sighting.
      await this.base.company.update({ where: { id: existing.id }, data: { lastSeenAt: now, ...(fill.placeId ? { placeId: l.placeId } : {}) } });
      return 'unchanged';
    }

    const current: MergeValues = {
      name: existing.name,
      website: existing.website,
      email: existing.email,
      phoneE164: existing.phoneE164,
      city: existing.city,
      country: existing.country,
    };
    const changes = mergeLead(current, { name: p.name, website: p.website, email: p.email, phoneE164: p.phoneE164, city: p.city, country: p.country }, existing.editedFields);
    // mergeLead only returns non-empty strings.
    const data: Prisma.CompanyUpdateInput = { ...fill, ...(changes as Record<string, string>) };

    if (changes.name) data.normalizedName = normaliseName(changes.name);
    if (changes.website) data.domain = normaliseDomain(changes.website);
    if (changes.email) data.emailHash = this.crypto.blindIndex(changes.email);
    if (changes.phoneE164) data.phoneHash = this.crypto.blindIndex(changes.phoneE164);

    // Keep the dedupe hash in step with the merged values, unless another lead already owns it.
    const merged = { ...current, ...changes };
    const nextHash = dedupeHash({
      domain: (data.domain as string | null | undefined) ?? existing.domain,
      normalizedName: (data.normalizedName as string | undefined) ?? existing.normalizedName,
      phoneE164: merged.phoneE164 ?? null,
      city: merged.city ?? null,
    });
    if (nextHash !== existing.dedupeHash) {
      const owner = await this.base.company.findUnique({ where: { dedupeHash: nextHash }, select: { id: true } });
      if (!owner) data.dedupeHash = nextHash;
    }

    if (!LOCKED_METHODS.has(existing.categoryMethod ?? '')) {
      if (existing.industryId !== p.industryId || existing.industryConfidence !== p.confidence) {
        data.industry = p.industryId ? { connect: { id: p.industryId } } : { disconnect: true };
        data.industryConfidence = p.confidence;
        data.categoryMethod = l.categoryMethod;
        data.categoryReason = l.categoryReason ?? null;
      }
      if (AUTO_STATUSES.has(existing.status)) {
        data.status = p.review ? 'review' : 'new';
        data.reviewReason = p.reviewReason;
      }
    }

    const fields = Object.keys(data).filter((k) => !['normalizedName', 'emailHash', 'phoneHash', 'dedupeHash'].includes(k));
    data.contentHash = l.contentHash ?? existing.contentHash;
    data.lastSeenAt = now;
    data.sourceUrl = l.sourceUrl;

    if (!fields.length) {
      await this.base.company.update({ where: { id: existing.id }, data: { lastSeenAt: now, contentHash: data.contentHash as string | null, sourceUrl: l.sourceUrl } });
      return 'unchanged';
    }
    // The extension writes the update row with before/after; this event says why.
    await this.prisma.company.update({ where: { id: existing.id }, data });
    await this.audit.record({ action: 'lead.merge', entity: 'Company', entityId: existing.id, after: { jobId, fields } });
    return 'updated';
  }
}
