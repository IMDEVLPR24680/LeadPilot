import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, Template } from '@prisma/client';
import { type SendChannel, type TemplateCreate, type TemplateItem, type TemplatePreview, type TemplateUpdate } from '@leadpilot/shared';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { ChannelsService } from './channels.service';
import { ComposerService } from './composer.service';
import type { WhatsappProvider } from './providers/whatsapp.provider';
import { EXAMPLE_VARS, hasPlaceholders, templateVariables, toMetaBody, unknownVariables } from './render';
import { WHATSAPP_PROVIDER } from './tokens';

type TemplateRow = Template & { industry: { id: string; name: string } | null };
const include = { industry: { select: { id: true, name: true } } } satisfies Prisma.TemplateInclude;

const META_STATUS: Record<string, TemplateItem['waStatus']> = {
  APPROVED: 'approved',
  PENDING: 'pending',
  IN_APPEAL: 'pending',
  REJECTED: 'rejected',
  PAUSED: 'paused',
  DISABLED: 'disabled',
  PENDING_DELETION: 'disabled',
  DELETED: 'disabled',
};

@Injectable()
export class TemplatesService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(WHATSAPP_PROVIDER) private readonly whatsapp: WhatsappProvider,
    private readonly channels: ChannelsService,
    private readonly composer: ComposerService,
  ) {}

  item(t: TemplateRow): TemplateItem {
    return {
      id: t.id,
      channel: t.channel as SendChannel,
      industry: t.industry,
      name: t.name,
      subject: t.subject,
      body: t.body,
      variables: t.variables,
      personalise: t.personalise,
      waTemplateName: t.waTemplateName,
      waLanguage: t.waLanguage,
      waCategory: t.waCategory,
      waStatus: t.waStatus,
      waRejectedReason: t.waRejectedReason,
      active: t.active,
      hasPlaceholders: hasPlaceholders(t.subject, t.body),
      updatedAt: t.updatedAt.toISOString(),
    };
  }

  async list(q: { channel?: SendChannel }): Promise<TemplateItem[]> {
    const rows = await this.prisma.template.findMany({ where: q.channel ? { channel: q.channel } : {}, include, orderBy: [{ channel: 'asc' }, { name: 'asc' }] });
    return rows.map((r) => this.item(r));
  }

  async get(id: string): Promise<TemplateRow> {
    const t = await this.prisma.template.findUnique({ where: { id }, include });
    if (!t) throw new NotFoundException({ code: 'TEMPLATE_NOT_FOUND', message: 'Template not found' });
    return t;
  }

  private checkText(channel: SendChannel, subject: string | null | undefined, body: string, personalise: boolean | undefined): void {
    const unknown = unknownVariables(subject, body);
    if (unknown.length) {
      throw new BadRequestException({ code: 'TEMPLATE_UNKNOWN_VARIABLE', message: `Unknown variable${unknown.length > 1 ? 's' : ''}: ${unknown.map((u) => `{{${u}}}`).join(', ')}` });
    }
    if (channel === 'whatsapp') {
      // Meta templates take positional text parameters; the AI line and links don't belong there.
      if (templateVariables(body).includes('one_line_personalisation') || personalise) {
        throw new BadRequestException({ code: 'TEMPLATE_WA_PERSONALISE', message: 'WhatsApp templates can’t use the AI personalisation line' });
      }
      if (/^\s*\{\{/.test(body) || /\}\}\s*$/.test(body)) {
        throw new BadRequestException({ code: 'TEMPLATE_WA_EDGE_VARIABLE', message: 'Meta doesn’t accept a variable at the very start or end of a template' });
      }
    }
  }

  async create(input: TemplateCreate): Promise<TemplateItem> {
    this.checkText(input.channel, input.subject, input.body, input.personalise);
    const t = await this.prisma.template.create({
      data: {
        channel: input.channel,
        industryId: input.industryId ?? null,
        name: input.name,
        subject: input.channel === 'email' ? (input.subject ?? null) : null,
        body: input.body,
        variables: templateVariables(`${input.subject ?? ''}\n${input.body}`),
        personalise: input.channel === 'email' ? (input.personalise ?? false) : false,
        waTemplateName: input.channel === 'whatsapp' ? (input.waTemplateName ?? null) : null,
        waLanguage: input.channel === 'whatsapp' ? (input.waLanguage ?? null) : null,
        waCategory: input.channel === 'whatsapp' ? (input.waCategory ?? null) : null,
        active: input.active ?? true,
      },
      include,
    });
    return this.item(t);
  }

  async update(id: string, input: TemplateUpdate): Promise<TemplateItem> {
    const t = await this.get(id);
    const channel = t.channel as SendChannel;
    const subject = input.subject !== undefined ? input.subject : t.subject;
    const body = input.body ?? t.body;
    this.checkText(channel, subject, body, input.personalise ?? t.personalise);
    if (channel === 'email' && !subject) throw new BadRequestException({ code: 'TEMPLATE_SUBJECT', message: 'Email templates need a subject' });

    const data: Prisma.TemplateUpdateInput = {
      name: input.name,
      active: input.active,
      ...(input.industryId !== undefined ? { industry: input.industryId ? { connect: { id: input.industryId } } : { disconnect: true } } : {}),
      subject: channel === 'email' ? subject : null,
      body,
      variables: templateVariables(`${subject ?? ''}\n${body}`),
      personalise: channel === 'email' ? input.personalise : false,
    };
    if (channel === 'whatsapp') {
      const submitted = t.waStatus !== null;
      const identityChanged =
        (input.waTemplateName !== undefined && input.waTemplateName !== t.waTemplateName) || (input.waLanguage !== undefined && input.waLanguage !== t.waLanguage);
      if (submitted && identityChanged) {
        throw new ConflictException({ code: 'TEMPLATE_WA_SUBMITTED', message: 'The name and language are fixed once submitted to Meta: create a new template instead' });
      }
      Object.assign(data, { waTemplateName: input.waTemplateName, waLanguage: input.waLanguage, waCategory: input.waCategory });
      // Meta approved the old text; the new one needs its own review.
      if (submitted && (body !== t.body || (input.waCategory && input.waCategory !== t.waCategory))) {
        Object.assign(data, { waStatus: null, waExternalId: null, waRejectedReason: null });
      }
    }
    return this.item(await this.prisma.template.update({ where: { id }, data, include }));
  }

  async remove(id: string): Promise<void> {
    await this.get(id);
    const used = await this.prisma.campaign.count({ where: { templateId: id } });
    if (used) throw new ConflictException({ code: 'TEMPLATE_IN_USE', message: `Used by ${used} campaign(s): deactivate it instead` });
    await this.prisma.message.updateMany({ where: { templateId: id }, data: { templateId: null } });
    await this.prisma.template.delete({ where: { id } });
  }

  /** Renders with a real lead when there is one (the industry's first), otherwise with sample values. */
  async preview(id: string, companyId?: string): Promise<TemplatePreview> {
    const t = await this.get(id);
    const company = await this.prisma.company.findFirst({
      where: companyId ? { id: companyId } : { status: { not: 'do_not_contact' }, ...(t.industryId ? { industryId: t.industryId } : {}) },
      include: { industry: { select: { name: true } }, contacts: { take: 1, orderBy: { isGeneral: 'asc' } } },
      orderBy: { createdAt: 'asc' },
    });
    const settings = await this.channels.settings();
    const contact = company?.contacts[0] ?? null;
    const vars = company
      ? this.composer.vars({ contact: contact ?? { name: null, isGeneral: true }, company }, settings, t.personalise ? '(An AI-written sentence about the company goes here, if one passes the checks.)' : null)
      : { ...EXAMPLE_VARS, sender_name: settings.senderName, sender_company: settings.companyName };
    const sample = company ? { companyName: company.name, contact: contact?.name ?? null } : null;
    if (t.channel === 'whatsapp') {
      return { subject: null, text: this.composer.whatsappParams(t, vars).preview, html: null, sample };
    }
    const email = this.composer.email({ template: t, vars, settings, domain: 'example.com', to: 'preview@example.com', token: 'preview-token-0000000000' });
    return { subject: email.subject, text: email.text, html: email.html ?? null, sample };
  }

  /** Sends a WhatsApp template to Meta for review. */
  async submit(id: string): Promise<TemplateItem> {
    const t = await this.get(id);
    if (t.channel !== 'whatsapp' || !t.waTemplateName || !t.waLanguage || !t.waCategory) {
      throw new BadRequestException({ code: 'TEMPLATE_NOT_WA', message: 'Only complete WhatsApp templates can be submitted' });
    }
    if (hasPlaceholders(t.body)) throw new BadRequestException({ code: 'TEMPLATE_PLACEHOLDERS', message: 'Replace the [edit: …] text first' });
    if (t.waStatus === 'approved' || t.waStatus === 'pending') throw new ConflictException({ code: 'TEMPLATE_SUBMITTED', message: 'Already submitted' });
    const { text, order } = toMetaBody(t.body);
    const res = await this.whatsapp.submitTemplate({
      name: t.waTemplateName,
      language: t.waLanguage,
      category: t.waCategory as 'marketing' | 'utility',
      body: text,
      examples: order.map((v) => EXAMPLE_VARS[v as keyof typeof EXAMPLE_VARS] ?? 'example'),
    });
    const updated = await this.prisma.template.update({
      where: { id },
      data: { waExternalId: res.id, waStatus: META_STATUS[res.status.toUpperCase()] ?? 'pending', waRejectedReason: null },
      include,
    });
    return this.item(updated);
  }

  /** Pulls every template's status from Meta. */
  async sync(): Promise<{ updated: number; remoteOnly: string[] }> {
    const remote = await this.whatsapp.syncTemplates();
    const local = await this.prisma.template.findMany({ where: { channel: 'whatsapp', waTemplateName: { not: null } } });
    let updated = 0;
    const remoteOnly: string[] = [];
    for (const r of remote) {
      const t = local.find((l) => l.waExternalId === r.id || (l.waTemplateName === r.name && l.waLanguage === r.language));
      if (!t) {
        remoteOnly.push(`${r.name} (${r.language})`);
        continue;
      }
      const status = META_STATUS[r.status.toUpperCase()] ?? t.waStatus;
      if (status !== t.waStatus || r.id !== t.waExternalId || (r.rejectedReason ?? null) !== t.waRejectedReason) {
        await this.prisma.template.update({ where: { id: t.id }, data: { waStatus: status, waExternalId: r.id, waRejectedReason: r.rejectedReason ?? null } });
        updated++;
      }
    }
    return { updated, remoteOnly };
  }
}
