import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { resolveTxt } from 'node:dns/promises';
import type { SendingDomain, SendingSettings, WaNumber } from '@prisma/client';
import {
  normaliseOptOutText,
  type ConsentRuleInput,
  type DnsRecordCheck,
  type SendingDomainItem,
  type SendingSettingsInput,
  type SendingSettingsItem,
  type WaNumberItem,
} from '@leadpilot/shared';
import { getEnv } from '../config/env';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import type { EmailProvider } from './providers/email.provider';
import type { WhatsappProvider } from './providers/whatsapp.provider';
import { EMAIL_PROVIDER, WHATSAPP_PROVIDER } from './tokens';
import type { ConsentRuleRow } from './consent';

const QUALITY_ORDER: Record<string, number> = { GREEN: 3, UNKNOWN: 2, YELLOW: 1, RED: 0 };
/** True when the rating got worse (unknown counts as no change). */
export function isQualityDowngrade(from: string, to: string): boolean {
  if (to === 'UNKNOWN') return false;
  return (QUALITY_ORDER[to] ?? 2) < (QUALITY_ORDER[from] ?? 2);
}

async function txt(name: string): Promise<string[]> {
  try {
    return (await resolveTxt(name)).map((parts) => parts.join(''));
  } catch {
    return [];
  }
}

@Injectable()
export class ChannelsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(EMAIL_PROVIDER) private readonly email: EmailProvider,
    @Inject(WHATSAPP_PROVIDER) private readonly whatsapp: WhatsappProvider,
  ) {}

  // ── Sending identity ──────────────────────────────────────────────────────

  async settings(): Promise<SendingSettings> {
    const row = await this.prisma.sendingSettings.findUnique({ where: { id: 1 } });
    if (row) return row;
    return this.prisma.sendingSettings.create({
      data: { id: 1, senderName: 'LeadPilot Team (placeholder)', companyName: 'Your Company (placeholder)', physicalAddress: 'Your postal address (placeholder)' },
    });
  }

  async settingsItem(): Promise<SendingSettingsItem> {
    const s = await this.settings();
    const env = getEnv();
    return {
      senderName: s.senderName,
      companyName: s.companyName,
      physicalAddress: s.physicalAddress,
      fromLocalPart: s.fromLocalPart,
      replyDomain: s.replyDomain,
      waClickToChat: s.waClickToChat,
      defaultDomainId: s.defaultDomainId,
      defaultWaNumberId: s.defaultWaNumberId,
      configured: !!s.configuredAt,
      dryRun: env.DRY_RUN,
      emailProvider: this.email.name,
      whatsappProvider: this.whatsapp.name,
    };
  }

  async updateSettings(input: SendingSettingsInput): Promise<SendingSettingsItem> {
    await this.settings();
    await this.prisma.sendingSettings.update({ where: { id: 1 }, data: { ...input, configuredAt: new Date() } });
    return this.settingsItem();
  }

  // ── Sending domains ───────────────────────────────────────────────────────

  domainItem(d: SendingDomain): SendingDomainItem {
    return {
      id: d.id,
      domain: d.domain,
      provider: d.provider,
      spfOk: d.spfOk,
      dkimOk: d.dkimOk,
      dmarcOk: d.dmarcOk,
      verified: d.spfOk === true && d.dkimOk === true && d.dmarcOk === true,
      details: (d.details as SendingDomainItem['details']) ?? null,
      checkedAt: d.checkedAt?.toISOString() ?? null,
      hourlyCap: d.hourlyCap,
      dailyCap: d.dailyCap,
    };
  }

  async domains(): Promise<SendingDomainItem[]> {
    return (await this.prisma.sendingDomain.findMany({ orderBy: { createdAt: 'asc' } })).map((d) => this.domainItem(d));
  }

  async domain(id: string): Promise<SendingDomain> {
    const d = await this.prisma.sendingDomain.findUnique({ where: { id } });
    if (!d) throw new NotFoundException({ code: 'DOMAIN_NOT_FOUND', message: 'Sending domain not found' });
    return d;
  }

  async createDomain(input: { domain: string; provider: string; hourlyCap: number; dailyCap: number }) {
    if (await this.prisma.sendingDomain.findUnique({ where: { domain: input.domain } })) {
      throw new ConflictException({ code: 'DOMAIN_EXISTS', message: 'That domain is already added' });
    }
    return this.domainItem(await this.prisma.sendingDomain.create({ data: input }));
  }

  async updateDomain(id: string, input: { provider?: string; hourlyCap?: number; dailyCap?: number }) {
    await this.domain(id);
    return this.domainItem(await this.prisma.sendingDomain.update({ where: { id }, data: input }));
  }

  /** SPF and DMARC from DNS; DKIM from the provider (SES knows whether its keys verify). */
  async checkDomain(id: string): Promise<SendingDomainItem> {
    const d = await this.domain(id);
    const [rootTxt, dmarcTxt, dkim] = await Promise.all([txt(d.domain), txt(`_dmarc.${d.domain}`), this.email.verifyDomain(d.domain)]);
    const spfRecords = rootTxt.filter((r) => r.toLowerCase().startsWith('v=spf1'));
    const spf: DnsRecordCheck = {
      ok: spfRecords.length === 1,
      found: spfRecords,
      expected: d.provider === 'ses' ? `${d.domain} TXT "v=spf1 include:amazonses.com ~all"` : `${d.domain} TXT "v=spf1 … ~all"`,
      note: spfRecords.length > 1 ? 'More than one SPF record: merge them into one' : undefined,
    };
    const dmarcRecords = dmarcTxt.filter((r) => r.toUpperCase().startsWith('V=DMARC1'));
    const dmarc: DnsRecordCheck = {
      ok: dmarcRecords.length === 1,
      found: dmarcRecords,
      expected: `_dmarc.${d.domain} TXT "v=DMARC1; p=none; rua=mailto:dmarc@${d.domain}"`,
    };
    const updated = await this.prisma.sendingDomain.update({
      where: { id },
      data: { spfOk: spf.ok, dmarcOk: dmarc.ok, dkimOk: dkim.ok, details: { spf, dkim, dmarc } as object, checkedAt: new Date() },
    });
    return this.domainItem(updated);
  }

  // ── WhatsApp numbers ──────────────────────────────────────────────────────

  numberItem(n: WaNumber): WaNumberItem {
    return {
      id: n.id,
      phoneNumberId: n.phoneNumberId,
      displayNumber: n.displayNumber,
      verifiedName: n.verifiedName,
      qualityRating: n.qualityRating,
      messagingLimit: n.messagingLimit,
      status: n.status,
      hourlyCap: n.hourlyCap,
      dailyCap: n.dailyCap,
    };
  }

  async numbers(): Promise<WaNumberItem[]> {
    return (await this.prisma.waNumber.findMany({ orderBy: { createdAt: 'asc' } })).map((n) => this.numberItem(n));
  }

  async createNumber(input: { phoneNumberId: string; displayNumber: string; verifiedName?: string | null; hourlyCap: number; dailyCap: number }) {
    if (await this.prisma.waNumber.findUnique({ where: { phoneNumberId: input.phoneNumberId } })) {
      throw new ConflictException({ code: 'WA_NUMBER_EXISTS', message: 'That phone number id is already added' });
    }
    return this.numberItem(await this.prisma.waNumber.create({ data: input }));
  }

  async updateNumber(id: string, input: { displayNumber?: string; verifiedName?: string | null; hourlyCap?: number; dailyCap?: number }) {
    if (!(await this.prisma.waNumber.findUnique({ where: { id } }))) throw new NotFoundException({ code: 'WA_NUMBER_NOT_FOUND', message: 'Number not found' });
    return this.numberItem(await this.prisma.waNumber.update({ where: { id }, data: input }));
  }

  // ── Consent rules and opt-out keywords ────────────────────────────────────

  async consentRules(): Promise<ConsentRuleRow[]> {
    return this.prisma.consentRule.findMany({ orderBy: [{ country: 'asc' }, { channel: 'asc' }] });
  }

  /** Replaces the whole table. A "*" rule per channel is always kept (it decides every other country). */
  async setConsentRules(rules: ConsentRuleInput[]) {
    const seen = new Set<string>();
    for (const r of rules) {
      const key = `${r.country}:${r.channel}`;
      if (seen.has(key)) throw new ConflictException({ code: 'CONSENT_RULE_DUPLICATE', message: `Two rules for ${r.country} ${r.channel}` });
      seen.add(key);
    }
    for (const channel of ['email', 'whatsapp'] as const) {
      if (!seen.has(`*:${channel}`)) rules.push({ country: '*', channel, mode: 'consent_required', note: 'Default' });
    }
    await this.prisma.consentRule.deleteMany({});
    await this.prisma.consentRule.createMany({ data: rules.map((r) => ({ ...r, note: r.note ?? null })) });
    return this.consentRules();
  }

  async optOutKeywords() {
    return this.prisma.optOutKeyword.findMany({ orderBy: [{ language: 'asc' }, { keyword: 'asc' }] });
  }

  async keywordList(): Promise<string[]> {
    return (await this.prisma.optOutKeyword.findMany({ select: { keyword: true } })).map((k) => k.keyword);
  }

  async setOptOutKeywords(keywords: { keyword: string; language: string }[]) {
    const unique = new Map<string, string>();
    for (const k of keywords) {
      const n = normaliseOptOutText(k.keyword);
      if (n) unique.set(n, k.language);
    }
    await this.prisma.optOutKeyword.deleteMany({});
    await this.prisma.optOutKeyword.createMany({ data: [...unique].map(([keyword, language]) => ({ keyword, language })) });
    return this.optOutKeywords();
  }
}
