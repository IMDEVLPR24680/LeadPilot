import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Prisma, type Campaign } from '@prisma/client';
import {
  audienceSchema,
  sendWindowSchema,
  throttleSchema,
  type Audience,
  type AudiencePreview,
  type CampaignCreate,
  type CampaignItem,
  type CampaignUpdate,
  type RecipientItem,
  type RecipientStatusValue,
  type SendChannel,
} from '@leadpilot/shared';
import type Redis from 'ioredis';
import { getEnv } from '../config/env';
import { REDIS } from '../redis/redis.module';
import { withRedisLock } from '../redis/lock';
import { AuditService } from '../audit/audit.service';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import type { AuthUser } from '../rbac/decorators';
import { autoPauseReason, CampaignMetricsService } from './campaign-metrics.service';
import { ChannelsService } from './channels.service';
import { consentBlocks, consentMode } from './consent';
import { hasPlaceholders } from './render';
import { maskEmail, maskPhone, newTrackingToken } from './tracking';
import { cityVariants } from '../leads/city';
import { TemplatesService } from './templates.service';

const include = {
  template: { select: { id: true, name: true } },
  sendingDomain: { select: { id: true, domain: true } },
  waNumber: { select: { id: true, displayNumber: true } },
  owner: { select: { id: true, name: true } },
} satisfies Prisma.CampaignInclude;
type CampaignRow = Prisma.CampaignGetPayload<{ include: typeof include }>;

type SkipKind = 'suppressed' | 'noConsent' | 'noAddress' | 'recentlyContacted';
const SKIP_STATUS: Record<Exclude<SkipKind, 'recentlyContacted'>, RecipientStatusValue> = {
  suppressed: 'skipped_suppressed',
  noConsent: 'skipped_no_consent',
  noAddress: 'skipped_no_address',
};

interface Candidate {
  companyId: string;
  /** null: a "General enquiries" contact will be made from the company's own email/phone */
  contactId: string | null;
  address: string | null;
  skip: SkipKind | null;
  skipReason: string | null;
}

const CHUNK = 1000;
/** Audiences are read this many companies at a time, up to MAX_AUDIENCE (larger ones are refused, never cut short). */
const AUDIENCE_PAGE = 5_000;
export const MAX_AUDIENCE = 200_000;
/**
 * Audiences up to this many companies are built during the launch request; larger ones by the
 * worker, while the campaign shows "launching" (P6: 145k recipients took 90 s, past the load
 * balancer's and CloudFront's 60 s).
 */
export const INLINE_LAUNCH_MAX = 5_000;
/** How often the worker looks for campaigns waiting to be built. */
const LAUNCH_POLL_MS = 5_000;
function chunks<T>(xs: T[], n = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

@Injectable()
export class CampaignsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(CampaignsService.name);
  private timer?: NodeJS.Timeout;
  private building = false;
  /** Overridden in tests to send a small audience down the worker's path. */
  inlineLaunchMax = INLINE_LAUNCH_MAX;

  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly crypto: FieldCrypto,
    private readonly channels: ChannelsService,
    private readonly templates: TemplatesService,
    private readonly metrics: CampaignMetricsService,
    private readonly audit: AuditService,
  ) {}

  onApplicationBootstrap(): void {
    if (!getEnv().RUN_WORKERS) return;
    this.timer = setInterval(() => {
      if (this.building) return;
      this.building = true;
      // One builder across workers; the lock outlives the largest build (about 2 minutes at 200k).
      withRedisLock(this.redis, 'lp:lock:campaign-launch', 15 * 60_000, () => this.buildLaunching())
        .catch((err: Error) => this.logger.error(`Campaign launch failed: ${err.message}`))
        .finally(() => (this.building = false));
    }, LAUNCH_POLL_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async item(c: CampaignRow): Promise<CampaignItem> {
    return {
      id: c.id,
      name: c.name,
      channel: c.channel as SendChannel,
      status: c.status,
      pausedReason: c.pausedReason,
      template: c.template,
      audience: audienceSchema.parse(c.audience ?? {}),
      startAt: c.startAt?.toISOString() ?? null,
      timezone: c.timezone,
      sendWindow: c.sendWindow ? sendWindowSchema.parse(c.sendWindow) : null,
      throttle: throttleSchema.parse(c.throttle ?? {}),
      sendingDomain: c.sendingDomain,
      waNumber: c.waNumber,
      owner: c.owner,
      startedAt: c.startedAt?.toISOString() ?? null,
      completedAt: c.completedAt?.toISOString() ?? null,
      createdAt: c.createdAt.toISOString(),
      stats: await this.metrics.stats(c.id),
    };
  }

  async list(q: { page: number; pageSize: number; status?: Campaign['status']; channel?: SendChannel; search?: string }) {
    const where: Prisma.CampaignWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.channel ? { channel: q.channel } : {}),
      ...(q.search ? { name: { contains: q.search, mode: 'insensitive' } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.campaign.findMany({ where, include, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.campaign.count({ where }),
    ]);
    return { items: await Promise.all(rows.map((r) => this.item(r))), total, page: q.page, pageSize: q.pageSize };
  }

  private async row(id: string): Promise<CampaignRow> {
    const c = await this.prisma.campaign.findUnique({ where: { id }, include });
    if (!c) throw new NotFoundException({ code: 'CAMPAIGN_NOT_FOUND', message: 'Campaign not found' });
    return c;
  }

  async get(id: string): Promise<CampaignItem> {
    return this.item(await this.row(id));
  }

  private async checkRefs(channel: SendChannel, input: { templateId?: string; sendingDomainId?: string | null; waNumberId?: string | null }) {
    if (input.templateId) {
      const t = await this.prisma.template.findUnique({ where: { id: input.templateId }, select: { channel: true, active: true } });
      if (!t) throw new BadRequestException({ code: 'TEMPLATE_NOT_FOUND', message: 'Template not found' });
      if (t.channel !== channel) throw new BadRequestException({ code: 'TEMPLATE_CHANNEL', message: `Choose a ${channel === 'email' ? 'an email' : 'a WhatsApp'} template` });
      if (!t.active) throw new BadRequestException({ code: 'TEMPLATE_INACTIVE', message: 'That template is inactive' });
    }
    if (input.sendingDomainId && !(await this.prisma.sendingDomain.findUnique({ where: { id: input.sendingDomainId } }))) {
      throw new BadRequestException({ code: 'DOMAIN_NOT_FOUND', message: 'Sending domain not found' });
    }
    if (input.waNumberId && !(await this.prisma.waNumber.findUnique({ where: { id: input.waNumberId } }))) {
      throw new BadRequestException({ code: 'WA_NUMBER_NOT_FOUND', message: 'WhatsApp number not found' });
    }
  }

  async create(user: AuthUser, input: CampaignCreate): Promise<CampaignItem> {
    await this.checkRefs(input.channel, input);
    const c = await this.prisma.campaign.create({
      data: {
        name: input.name,
        channel: input.channel,
        templateId: input.templateId,
        audience: input.audience as object,
        startAt: input.startAt ? new Date(input.startAt) : null,
        timezone: input.timezone,
        sendWindow: (input.sendWindow ?? undefined) as object | undefined,
        throttle: input.throttle as object,
        sendingDomainId: input.channel === 'email' ? (input.sendingDomainId ?? null) : null,
        waNumberId: input.channel === 'whatsapp' ? (input.waNumberId ?? null) : null,
        ownerId: user.id,
      },
      include,
    });
    return this.item(c);
  }

  /** Drafts can change freely; once launched, only the name, pace and window. */
  async update(id: string, input: CampaignUpdate): Promise<CampaignItem> {
    const c = await this.row(id);
    if (c.status === 'completed' || c.status === 'cancelled') throw new ConflictException({ code: 'CAMPAIGN_FINISHED', message: 'This campaign has finished' });
    const launched = c.status !== 'draft';
    const locked = (['templateId', 'audience', 'startAt', 'sendingDomainId', 'waNumberId'] as const).filter((k) => input[k] !== undefined);
    if (launched && locked.length) {
      throw new ConflictException({ code: 'CAMPAIGN_LAUNCHED', message: 'After launch only the name, throttle, time zone and send window can change' });
    }
    await this.checkRefs(c.channel as SendChannel, input);
    const data: Prisma.CampaignUncheckedUpdateInput = {
      name: input.name,
      templateId: input.templateId,
      audience: input.audience as object | undefined,
      startAt: input.startAt === undefined ? undefined : input.startAt ? new Date(input.startAt) : null,
      timezone: input.timezone,
      sendWindow: input.sendWindow === undefined ? undefined : input.sendWindow === null ? Prisma.DbNull : (input.sendWindow as object),
      throttle: input.throttle as object | undefined,
      sendingDomainId: c.channel === 'email' ? input.sendingDomainId : undefined,
      waNumberId: c.channel === 'whatsapp' ? input.waNumberId : undefined,
    };
    await this.prisma.campaign.update({ where: { id }, data });
    return this.get(id);
  }

  async remove(id: string): Promise<void> {
    const c = await this.row(id);
    if (c.status !== 'draft') throw new ConflictException({ code: 'CAMPAIGN_NOT_DRAFT', message: 'Only drafts can be deleted: cancel it instead' });
    await this.prisma.campaign.delete({ where: { id } });
  }

  // ── Audience ──────────────────────────────────────────────────────────────

  private companyWhere(a: Audience): Prisma.CompanyWhereInput {
    return {
      status: { in: a.statuses },
      ...(a.industryIds.length ? { industryId: { in: a.industryIds } } : {}),
      ...(a.countries.length ? { country: { in: a.countries } } : {}),
      ...(a.cities.length ? { city: { in: a.cities.flatMap(cityVariants) } } : {}),
      ...(a.minConfidence > 0 ? { industryConfidence: { gte: a.minConfidence } } : {}),
    };
  }

  /**
   * One recipient per company: the first named contact with an address on this channel,
   * else the "General enquiries" contact (made from the company's published email/phone).
   * Every check the send worker repeats is applied here, so the preview is honest.
   */
  private async candidates(channel: SendChannel, a: Audience): Promise<Candidate[]> {
    // A page at a time (P6: previously one query, silently cut off at 50,000 companies).
    const companies = [];
    for (let after: string | undefined; ; ) {
      const page = await this.prisma.company.findMany({
        where: { ...this.companyWhere(a), ...(after ? { id: { gt: after } } : {}) },
        select: {
          id: true,
          email: true,
          phoneE164: true,
          country: true,
          contacts: { select: { id: true, email: true, phoneE164: true, isGeneral: true, optInStatus: true, waOptInStatus: true }, orderBy: [{ isGeneral: 'asc' }, { createdAt: 'asc' }] },
        },
        orderBy: { id: 'asc' },
        take: AUDIENCE_PAGE,
      });
      companies.push(...page);
      if (page.length < AUDIENCE_PAGE) break;
      if (companies.length >= MAX_AUDIENCE) {
        throw new BadRequestException({
          code: 'AUDIENCE_TOO_LARGE',
          message: `This audience has more than ${MAX_AUDIENCE.toLocaleString('en')} companies. Narrow it (industry, country, city) or split it into several campaigns.`,
        });
      }
      after = page.at(-1)!.id;
    }
    const rules = await this.channels.consentRules();
    const addr = (x: { email: string | null; phoneE164: string | null }) => (channel === 'email' ? x.email : x.phoneE164);

    const picked = companies.map((co) => {
      const contact = co.contacts.find((ct) => !ct.isGeneral && addr(ct)) ?? co.contacts.find((ct) => ct.isGeneral && (addr(ct) || addr(co))) ?? null;
      const address = contact ? (addr(contact) ?? addr(co)) : addr(co);
      return { co, contact, address };
    });

    // Suppression: any address of the contact or the company, on any channel.
    const hashes = new Set<string>();
    for (const p of picked) for (const v of [p.address, p.contact?.email, p.contact?.phoneE164, p.co.email, p.co.phoneE164]) if (v) hashes.add(this.crypto.blindIndex(v));
    const suppressed = new Set<string>();
    for (const part of chunks([...hashes])) {
      for (const row of await this.prisma.suppressionEntry.findMany({ where: { valueHash: { in: part } }, select: { valueHash: true } })) suppressed.add(row.valueHash);
    }

    const recent = new Set<string>();
    if (a.excludeContactedDays > 0) {
      const since = new Date(Date.now() - a.excludeContactedDays * 86_400_000);
      for (const part of chunks(picked.map((p) => p.co.id))) {
        const rows = await this.prisma.campaignRecipient.findMany({
          where: { sentAt: { gte: since }, campaign: { channel }, contact: { companyId: { in: part } } },
          select: { contact: { select: { companyId: true } } },
        });
        for (const r of rows) recent.add(r.contact.companyId);
      }
    }

    return picked.map(({ co, contact, address }) => {
      const base = { companyId: co.id, contactId: contact?.id ?? null, address };
      if (!address) return { ...base, skip: 'noAddress', skipReason: channel === 'email' ? 'No email address' : 'No phone number' };
      const isSuppressed = [address, contact?.email, contact?.phoneE164, co.email, co.phoneE164].some((v) => v && suppressed.has(this.crypto.blindIndex(v)));
      if (isSuppressed) return { ...base, skip: 'suppressed', skipReason: 'On the suppression list' };
      const blocked = consentBlocks({
        channel,
        mode: consentMode(rules, co.country, channel),
        optInStatus: contact?.optInStatus ?? 'unknown',
        waOptInStatus: contact?.waOptInStatus ?? 'unknown',
      });
      if (blocked) return { ...base, skip: 'noConsent', skipReason: blocked };
      if (recent.has(co.id)) return { ...base, skip: 'recentlyContacted', skipReason: `Contacted on this channel in the last ${a.excludeContactedDays} days` };
      return { ...base, skip: null, skipReason: null };
    });
  }

  private summarise(cands: Candidate[]) {
    const n = (k: SkipKind) => cands.filter((c) => c.skip === k).length;
    return {
      companies: cands.length,
      recipients: cands.filter((c) => c.address).length,
      willSend: cands.filter((c) => !c.skip).length,
      skipped: { suppressed: n('suppressed'), noConsent: n('noConsent'), noAddress: n('noAddress'), recentlyContacted: n('recentlyContacted') },
    };
  }

  /** Problems that stop a launch. Under DRY_RUN the sending identity and DNS checks only warn. */
  private async launchProblems(channel: SendChannel, templateId: string, sendingDomainId: string | null, waNumberId: string | null): Promise<{ blocking: string[]; warnings: string[] }> {
    const dryRun = getEnv().DRY_RUN;
    const blocking: string[] = [];
    const soft: string[] = [];
    const t = await this.prisma.template.findUnique({ where: { id: templateId } });
    const settings = await this.channels.settings();
    if (!t || !t.active) blocking.push('The template is missing or inactive.');
    if (t && hasPlaceholders(t.subject, t.body)) soft.push('The template still has [edit: …] text to replace.');
    if (channel === 'email') {
      if (!settings.configuredAt) soft.push('The sending identity (sender name, company, postal address) is still the placeholder: set it under Sending settings.');
      const domainId = sendingDomainId ?? settings.defaultDomainId;
      const domain = domainId ? await this.prisma.sendingDomain.findUnique({ where: { id: domainId } }) : null;
      if (!domain) blocking.push('No sending domain: add one under Sending settings.');
      else if (!(domain.spfOk && domain.dkimOk && domain.dmarcOk)) soft.push(`${domain.domain} hasn’t passed the SPF, DKIM and DMARC checks.`);
    } else {
      if (t && t.waStatus !== 'approved') blocking.push('The WhatsApp template isn’t approved by Meta yet.');
      const numberId = waNumberId ?? settings.defaultWaNumberId;
      const number = numberId ? await this.prisma.waNumber.findUnique({ where: { id: numberId } }) : null;
      if (!number) blocking.push('No WhatsApp number: add one under Sending settings.');
      else if (number.status !== 'active') blocking.push(`WhatsApp number ${number.displayNumber} is ${number.status} (quality ${number.qualityRating}).`);
    }
    if (dryRun) return { blocking, warnings: soft.map((w) => `${w} (Allowed now because DRY_RUN is on: nothing is really sent.)`) };
    return { blocking: [...blocking, ...soft], warnings: [] };
  }

  async preview(input: { channel: SendChannel; templateId: string; audience: Audience; sendingDomainId?: string | null; waNumberId?: string | null }): Promise<AudiencePreview> {
    await this.checkRefs(input.channel, input);
    const cands = await this.candidates(input.channel, input.audience);
    const problems = await this.launchProblems(input.channel, input.templateId, input.sendingDomainId ?? null, input.waNumberId ?? null);
    const first = cands.find((c) => !c.skip);
    const sample = await this.templates.preview(input.templateId, first?.companyId).catch(() => null);
    const warnings = [...problems.blocking, ...problems.warnings];
    if (input.channel === 'whatsapp') warnings.push('WhatsApp only goes to contacts who opted in (Meta policy).');
    return { ...this.summarise(cands), sample, warnings };
  }

  /**
   * Starts (or schedules) the campaign. Small audiences are built right away; larger ones are
   * marked "launching" and built by the worker (buildLaunching), so the request returns at once.
   */
  async launch(user: AuthUser, id: string): Promise<CampaignItem> {
    const c = await this.row(id);
    if (c.status !== 'draft') throw new ConflictException({ code: 'CAMPAIGN_NOT_DRAFT', message: 'Only a draft can be launched' });
    const channel = c.channel as SendChannel;
    const problems = await this.launchProblems(channel, c.templateId, c.sendingDomainId, c.waNumberId);
    if (problems.blocking.length) throw new ConflictException({ code: 'CAMPAIGN_NOT_READY', message: problems.blocking.join(' ') });

    const audience = audienceSchema.parse(c.audience ?? {});
    const size = await this.prisma.company.count({ where: this.companyWhere(audience) });
    if (size > MAX_AUDIENCE) {
      throw new BadRequestException({
        code: 'AUDIENCE_TOO_LARGE',
        message: `This audience has more than ${MAX_AUDIENCE.toLocaleString('en')} companies. Narrow it (industry, country, city) or split it into several campaigns.`,
      });
    }
    if (size > this.inlineLaunchMax) {
      await this.prisma.campaign.update({ where: { id }, data: { status: 'launching', launchedById: user.id, pausedReason: null } });
      await this.audit.record({ action: 'campaign.launch', entity: 'Campaign', entityId: id, after: { companies: size, building: 'worker', dryRun: getEnv().DRY_RUN } });
      return this.get(id);
    }
    await this.build(c, user.id, audience);
    return this.get(id);
  }

  /** Worker: builds every campaign waiting in "launching". A failure puts it back to draft with the reason. */
  async buildLaunching(): Promise<number> {
    const waiting = await this.prisma.campaign.findMany({ where: { status: 'launching' }, include, orderBy: { updatedAt: 'asc' } });
    for (const c of waiting) {
      try {
        await this.build(c, c.launchedById ?? c.ownerId, audienceSchema.parse(c.audience ?? {}));
      } catch (err) {
        const reason = (err as { response?: { message?: string } }).response?.message ?? (err as Error).message;
        this.logger.warn(`Campaign ${c.id} could not be launched: ${reason}`);
        await this.prisma.campaign.updateMany({ where: { id: c.id, status: 'launching' }, data: { status: 'draft', pausedReason: `Launch failed: ${reason}`.slice(0, 500) } });
        await this.prisma.notification.create({
          data: { userId: c.launchedById ?? c.ownerId, type: 'campaign_launch_failed', title: `“${c.name}” couldn’t be launched`, body: reason.slice(0, 500), link: `/campaigns/${c.id}` },
        });
      }
    }
    return waiting.length;
  }

  /** Builds the recipient list and starts (or schedules) the campaign. Safe to repeat after a crash. */
  private async build(c: CampaignRow, userId: string, audience: Audience): Promise<void> {
    const id = c.id;
    const channel = c.channel as SendChannel;
    const cands = (await this.candidates(channel, audience)).filter((x) => x.skip !== 'recentlyContacted');
    const summary = this.summarise(cands);
    if (!summary.willSend) throw new ConflictException({ code: 'CAMPAIGN_EMPTY', message: 'Nobody in this audience can be sent to' });

    // "General enquiries" contacts for companies that only have a published address.
    for (const cand of cands.filter((x) => !x.contactId && x.address)) {
      const co = await this.prisma.company.findUnique({ where: { id: cand.companyId }, select: { email: true, phoneE164: true } });
      const contact = await this.prisma.contact.create({
        data: {
          companyId: cand.companyId,
          name: 'General enquiries',
          isGeneral: true,
          email: co?.email ?? null,
          emailHash: co?.email ? this.crypto.blindIndex(co.email) : null,
          phoneE164: co?.phoneE164 ?? null,
          phoneHash: co?.phoneE164 ? this.crypto.blindIndex(co.phoneE164) : null,
        },
      });
      cand.contactId = contact.id;
    }

    const rows = cands
      .filter((x): x is Candidate & { contactId: string } => !!x.contactId)
      .map((x) => ({
        campaignId: id,
        contactId: x.contactId,
        trackingToken: newTrackingToken(),
        status: x.skip ? SKIP_STATUS[x.skip as Exclude<SkipKind, 'recentlyContacted'>] : ('pending' as const),
        skipReason: x.skipReason,
      }));
    for (const part of chunks(rows)) await this.prisma.campaignRecipient.createMany({ data: part, skipDuplicates: true });

    const now = new Date();
    const scheduled = c.startAt && c.startAt > now;
    // Only from draft (inline) or launching (worker): a campaign cancelled meanwhile stays cancelled.
    const started = await this.prisma.campaign.updateMany({
      where: { id, status: { in: ['draft', 'launching'] } },
      data: { status: scheduled ? 'scheduled' : 'running', startedAt: scheduled ? null : now, launchedById: userId, pausedReason: null },
    });
    if (!started.count) {
      await this.prisma.campaignRecipient.updateMany({ where: { campaignId: id, status: 'pending' }, data: { status: 'failed', failureReason: 'Campaign cancelled' } });
      return;
    }
    await this.audit.record({ action: 'campaign.launch', entity: 'Campaign', entityId: id, after: { ...summary, scheduled: !!scheduled, dryRun: getEnv().DRY_RUN } });
  }


  async pause(user: AuthUser, id: string): Promise<CampaignItem> {
    const c = await this.row(id);
    if (c.status !== 'running' && c.status !== 'scheduled') throw new ConflictException({ code: 'CAMPAIGN_NOT_RUNNING', message: 'Only a running or scheduled campaign can be paused' });
    await this.metrics.pause(id, c.name, 'Paused by a user', 'campaign.pause');
    // Recipients already queued go back to pending when the worker picks them up.
    return this.get(id);
  }

  async resume(user: AuthUser, id: string): Promise<CampaignItem> {
    const c = await this.row(id);
    if (c.status !== 'paused') throw new ConflictException({ code: 'CAMPAIGN_NOT_PAUSED', message: 'Only a paused campaign can be resumed' });
    const reason = autoPauseReason(await this.metrics.stats(id));
    if (reason) throw new ConflictException({ code: 'CAMPAIGN_RATES', message: `${reason}. Clean the list and start a new campaign, or cancel this one.` });
    const problems = await this.launchProblems(c.channel as SendChannel, c.templateId, c.sendingDomainId, c.waNumberId);
    if (problems.blocking.length) throw new ConflictException({ code: 'CAMPAIGN_NOT_READY', message: problems.blocking.join(' ') });
    const scheduled = c.startAt && c.startAt > new Date() && !c.startedAt;
    await this.prisma.campaign.update({ where: { id }, data: { status: scheduled ? 'scheduled' : 'running', pausedReason: null, startedAt: c.startedAt ?? (scheduled ? null : new Date()) } });
    await this.audit.record({ action: 'campaign.resume', entity: 'Campaign', entityId: id });
    return this.get(id);
  }

  async cancel(user: AuthUser, id: string): Promise<CampaignItem> {
    const c = await this.row(id);
    if (c.status === 'completed' || c.status === 'cancelled') throw new ConflictException({ code: 'CAMPAIGN_FINISHED', message: 'This campaign has already finished' });
    await this.prisma.campaign.update({ where: { id }, data: { status: 'cancelled', completedAt: new Date() } });
    await this.prisma.campaignRecipient.updateMany({ where: { campaignId: id, status: 'pending' }, data: { status: 'failed', failureReason: 'Campaign cancelled' } });
    await this.audit.record({ action: 'campaign.cancel', entity: 'Campaign', entityId: id });
    return this.get(id);
  }

  async recipients(id: string, q: { page: number; pageSize: number; status?: RecipientStatusValue }) {
    const c = await this.row(id);
    const where: Prisma.CampaignRecipientWhereInput = { campaignId: id, ...(q.status ? { status: q.status } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.campaignRecipient.findMany({
        where,
        include: { contact: { select: { name: true, email: true, phoneE164: true, companyId: true, company: { select: { name: true } } } } },
        orderBy: [{ sentAt: { sort: 'desc', nulls: 'last' } }, { trackingToken: 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.campaignRecipient.count({ where }),
    ]);
    const items: RecipientItem[] = rows.map((r) => {
      const address = c.channel === 'email' ? r.contact.email : r.contact.phoneE164;
      return {
        contactId: r.contactId,
        companyId: r.contact.companyId,
        companyName: r.contact.company.name,
        contactName: r.contact.name,
        address: address ? (c.channel === 'email' ? maskEmail(address) : maskPhone(address)) : null,
        status: r.status,
        skipReason: r.skipReason,
        failureReason: r.failureReason,
        sentAt: r.sentAt?.toISOString() ?? null,
        deliveredAt: r.deliveredAt?.toISOString() ?? null,
        openedAt: r.openedAt?.toISOString() ?? null,
        clickedAt: r.clickedAt?.toISOString() ?? null,
        repliedAt: r.repliedAt?.toISOString() ?? null,
        bounced: r.bounced,
        complained: r.complained,
        unsubscribed: r.unsubscribed,
        trackingToken: r.trackingToken,
      };
    });
    return { items, total, page: q.page, pageSize: q.pageSize };
  }
}
