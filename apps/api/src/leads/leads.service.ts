import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, PrismaClient, type Company, type Contact } from '@prisma/client';
import type {
  BulkLeadsInput,
  CategoryMethod,
  CompanyStatusValue,
  LeadDetail,
  LeadListItem,
  ListLeadsQuery,
  Paginated,
  UpdateLeadInput,
} from '@leadpilot/shared';
import { AuditService } from '../audit/audit.service';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { BASE_PRISMA, PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import type { AuthUser } from '../rbac/decorators';
import { dedupeHash, normaliseDomain, normaliseEmail, normaliseName, normalisePhone, normaliseWebsite } from './lead-normalise';

const include = {
  industry: { select: { id: true, name: true } },
  source: { select: { id: true, name: true } },
} as const;
type CompanyRow = Company & { industry: { id: string; name: string } | null; source: { id: string; name: string } | null };

@Injectable()
export class LeadsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(BASE_PRISMA) private readonly base: PrismaClient,
    private readonly crypto: FieldCrypto,
    private readonly audit: AuditService,
  ) {}

  /**
   * Row-level scope from the user's role: everything, the industries of the
   * user's groups, or only leads assigned to them (Sales Staff; assignment
   * arrives with the CRM in P4).
   */
  async scope(user: AuthUser): Promise<Prisma.CompanyWhereInput> {
    const role = await this.base.role.findUnique({ where: { id: user.roleId }, select: { dataScope: true } });
    switch (role?.dataScope ?? 'assigned_only') {
      case 'all':
        return {};
      case 'group': {
        const groups = await this.base.userGroup.findMany({ where: { userId: user.id }, select: { group: { select: { industryId: true } } } });
        const ids = groups.map((g) => g.group.industryId).filter((x): x is string => !!x);
        return { industryId: { in: ids } };
      }
      default:
        return { crmLeads: { some: { assignedToId: user.id } } };
    }
  }

  buildWhere(q: Omit<ListLeadsQuery, 'page' | 'pageSize'>): Prisma.CompanyWhereInput {
    const and: Prisma.CompanyWhereInput[] = [];
    if (q.industryId === 'none') and.push({ industryId: null });
    else if (q.industryId) and.push({ industryId: q.industryId });
    if (q.sourceId) and.push({ sourceId: q.sourceId });
    if (q.status) and.push({ status: q.status });
    if (q.country) and.push({ country: q.country });
    if (q.city) and.push({ city: { equals: q.city, mode: 'insensitive' } });
    if (q.maxConfidence !== undefined) and.push({ OR: [{ industryConfidence: { lte: q.maxConfidence } }, { industryConfidence: null }] });
    if (q.search) {
      const s = q.search.trim();
      const or: Prisma.CompanyWhereInput[] = [
        { name: { contains: s, mode: 'insensitive' } },
        { domain: { contains: s.toLowerCase() } },
        { city: { contains: s, mode: 'insensitive' } },
      ];
      // Email and phone are encrypted: match them exactly through the blind index.
      const email = normaliseEmail(s);
      if (email) or.push({ emailHash: this.crypto.blindIndex(email) });
      const phone = normalisePhone(s);
      if (phone) or.push({ phoneHash: this.crypto.blindIndex(phone) });
      and.push({ OR: or });
    }
    return and.length ? { AND: and } : {};
  }

  private orderBy(q: Pick<ListLeadsQuery, 'sort' | 'order'>): Prisma.CompanyOrderByWithRelationInput[] {
    const dir = q.order;
    if (q.sort === 'name') return [{ normalizedName: dir }, { id: 'asc' }];
    if (q.sort === 'confidence') return [{ industryConfidence: { sort: dir, nulls: 'first' } }, { id: 'asc' }];
    return [{ collectedAt: dir }, { id: 'asc' }];
  }

  async list(user: AuthUser, q: ListLeadsQuery): Promise<Paginated<LeadListItem>> {
    const where: Prisma.CompanyWhereInput = { AND: [await this.scope(user), this.buildWhere(q)] };
    const [total, rows] = await Promise.all([
      this.prisma.company.count({ where }),
      this.prisma.company.findMany({ where, include, orderBy: this.orderBy(q), skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    ]);
    return { items: rows.map((r) => this.toListItem(r)), total, page: q.page, pageSize: q.pageSize };
  }

  /** Up to `limit` rows for export, in list order. */
  async listAll(user: AuthUser, q: Omit<ListLeadsQuery, 'page' | 'pageSize'>, limit: number): Promise<LeadListItem[]> {
    const where: Prisma.CompanyWhereInput = { AND: [await this.scope(user), this.buildWhere(q)] };
    const rows = await this.prisma.company.findMany({ where, include, orderBy: this.orderBy(q), take: limit });
    return rows.map((r) => this.toListItem(r));
  }

  async get(user: AuthUser, id: string): Promise<LeadDetail> {
    const row = await this.findScoped(user, id, { ...include, contacts: { orderBy: { createdAt: 'asc' } } });
    const contacts = (row as CompanyRow & { contacts: Contact[] }).contacts;
    return {
      ...this.toListItem(row),
      placeId: row.placeId,
      sourceUrl: row.sourceUrl,
      sourceType: row.sourceType,
      lawfulBasis: row.lawfulBasis,
      categoryReason: row.categoryReason,
      reviewReason: row.reviewReason,
      editedFields: row.editedFields,
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
      retentionUntil: row.retentionUntil?.toISOString() ?? null,
      contacts: contacts.map((c) => ({
        id: c.id,
        name: c.name,
        role: c.role,
        email: c.email,
        phone: c.phoneE164,
        isGeneral: c.isGeneral,
        optInStatus: c.optInStatus,
        optInSource: c.optInSource,
        waOptInStatus: c.waOptInStatus,
        waOptInSource: c.waOptInSource,
      })),
    };
  }

  async update(user: AuthUser, id: string, input: UpdateLeadInput): Promise<LeadDetail> {
    const existing = await this.findScoped(user, id, include);
    const data: Prisma.CompanyUpdateInput = {};
    const edited = new Set(existing.editedFields);
    const touch = (field: string) => edited.add(field);

    if (input.name !== undefined) {
      data.name = input.name;
      data.normalizedName = normaliseName(input.name);
      touch('name');
    }
    if (input.website !== undefined) {
      const website = input.website === null ? null : normaliseWebsite(input.website);
      if (input.website !== null && !website) throw new BadRequestException({ code: 'WEBSITE_INVALID', message: 'Enter a full web address' });
      data.website = website;
      data.domain = normaliseDomain(website);
      touch('website');
    }
    if (input.email !== undefined) {
      data.email = input.email;
      data.emailHash = input.email ? this.crypto.blindIndex(input.email) : null;
      touch('email');
    }
    const country = input.country !== undefined ? input.country : existing.country;
    if (input.phone !== undefined) {
      const phone = input.phone === null ? null : normalisePhone(input.phone, country);
      if (input.phone !== null && !phone) {
        throw new BadRequestException({ code: 'PHONE_INVALID', message: 'That phone number is not valid for the lead’s country' });
      }
      data.phoneE164 = phone;
      data.phoneHash = phone ? this.crypto.blindIndex(phone) : null;
      touch('phoneE164');
    }
    if (input.city !== undefined) {
      data.city = input.city;
      touch('city');
    }
    if (input.country !== undefined) {
      data.country = input.country;
      touch('country');
    }
    if (input.status !== undefined) {
      data.status = input.status;
      if (input.status !== 'review') data.reviewReason = null;
    }
    if (input.lawfulBasis !== undefined) data.lawfulBasis = input.lawfulBasis;

    const hash = dedupeHash({
      domain: data.domain !== undefined ? (data.domain as string | null) : existing.domain,
      normalizedName: (data.normalizedName as string | undefined) ?? existing.normalizedName,
      phoneE164: data.phoneE164 !== undefined ? (data.phoneE164 as string | null) : existing.phoneE164,
      city: data.city !== undefined ? (data.city as string | null) : existing.city,
    });
    if (hash !== existing.dedupeHash) {
      const other = await this.base.company.findUnique({ where: { dedupeHash: hash }, select: { id: true, name: true } });
      if (other) {
        throw new ConflictException({ code: 'LEAD_DUPLICATE', message: `This would duplicate “${other.name}”`, duplicateId: other.id });
      }
      data.dedupeHash = hash;
    }
    data.editedFields = [...edited];
    await this.prisma.company.update({ where: { id }, data });
    return this.get(user, id);
  }

  /** Manual category. `null` sends the lead to the review queue. */
  async recategorise(user: AuthUser, id: string, industryId: string | null): Promise<LeadDetail> {
    const existing = await this.findScoped(user, id, include);
    if (industryId) await this.assertIndustry(industryId);
    await this.prisma.company.update({
      where: { id },
      data: industryId
        ? {
            industry: { connect: { id: industryId } },
            industryConfidence: 1,
            categoryMethod: 'manual',
            categoryReason: 'Set by an admin',
            reviewReason: null,
            ...(existing.status === 'review' ? { status: 'active' as const } : {}),
          }
        : { industry: { disconnect: true }, industryConfidence: null, categoryMethod: 'manual', categoryReason: 'Cleared by an admin', status: 'review', reviewReason: 'No industry' },
    });
    return this.get(user, id);
  }

  async bulk(user: AuthUser, input: BulkLeadsInput): Promise<{ count: number }> {
    const where: Prisma.CompanyWhereInput = { AND: [await this.scope(user), { id: { in: input.ids } }] };
    if (input.action === 'delete') {
      const { count } = await this.prisma.company.deleteMany({ where });
      await this.audit.record({ action: 'lead.bulk_delete', entity: 'Company', after: { count, ids: input.ids } });
      return { count };
    }
    if (input.action === 'set_status') {
      const { count } = await this.prisma.company.updateMany({
        where,
        data: { status: input.status, ...(input.status !== 'review' ? { reviewReason: null } : {}) },
      });
      return { count };
    }
    if (input.industryId) await this.assertIndustry(input.industryId);
    const set = input.industryId
      ? { industryId: input.industryId, industryConfidence: 1, categoryMethod: 'manual' as const, categoryReason: 'Set by an admin', reviewReason: null }
      : { industryId: null, industryConfidence: null, categoryMethod: 'manual' as const, categoryReason: 'Cleared by an admin' };
    const { count } = await this.prisma.company.updateMany({ where, data: set });
    // Leads leave (or enter) the review queue with their category.
    await this.prisma.company.updateMany(
      input.industryId
        ? { where: { AND: [where, { status: 'review' }] }, data: { status: 'active' } }
        : { where: { AND: [where, { status: { in: ['new', 'active'] } }] }, data: { status: 'review', reviewReason: 'No industry' } },
    );
    return { count };
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    await this.findScoped(user, id, include);
    await this.prisma.company.delete({ where: { id } });
  }

  private async assertIndustry(id: string): Promise<void> {
    const found = await this.base.industry.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw new BadRequestException({ code: 'INDUSTRY_NOT_FOUND', message: 'Industry not found' });
  }

  private async findScoped<I extends Prisma.CompanyInclude>(user: AuthUser, id: string, inc: I): Promise<CompanyRow> {
    const row = await this.prisma.company.findFirst({ where: { AND: [await this.scope(user), { id }] }, include: inc });
    if (!row) {
      // Don't reveal whether an out-of-scope lead exists.
      const exists = await this.base.company.count({ where: { id } });
      if (exists && !(await this.canSeeAll(user))) throw new ForbiddenException({ code: 'LEAD_OUT_OF_SCOPE', message: 'Lead not found' });
      throw new NotFoundException({ code: 'LEAD_NOT_FOUND', message: 'Lead not found' });
    }
    return row as unknown as CompanyRow;
  }

  private async canSeeAll(user: AuthUser): Promise<boolean> {
    const role = await this.base.role.findUnique({ where: { id: user.roleId }, select: { dataScope: true } });
    return role?.dataScope === 'all';
  }

  toListItem(r: CompanyRow): LeadListItem {
    return {
      id: r.id,
      name: r.name,
      website: r.website,
      domain: r.domain,
      email: r.email,
      phone: r.phoneE164,
      city: r.city,
      country: r.country,
      industry: r.industry,
      industryConfidence: r.industryConfidence,
      categoryMethod: r.categoryMethod as CategoryMethod | null,
      status: r.status as CompanyStatusValue,
      source: r.source,
      collectedAt: r.collectedAt.toISOString(),
    };
  }
}
