import { Injectable, Logger } from '@nestjs/common';
import type { SendingSettings, Template } from '@prisma/client';
import { getEnv } from '../config/env';
import type { OutboundEmail } from './providers/email.provider';
import { newMessageId } from './providers/email.provider';
import { renderSubject, renderText, rewriteLinks, textToHtml, toMetaBody, type TemplateVars } from './render';
import { clickUrl, oneClickUnsubscribeUrl, openPixelUrl, replyAddress, unsubscribePageUrl, whatsappLink } from './tracking';

export interface LeadContext {
  contact: { name: string | null; isGeneral: boolean };
  company: { name: string; domain?: string | null; city: string | null; country: string | null; industry: { name: string } | null };
}

const FORBIDDEN_IN_LINE = /(\d|https?:|www\.|@|%|\$|€|£|₨|\brs\.?\b|\bpkr\b|\bfree\b|\bdiscount\b|\bguarantee|\boffer\b|\bdeal\b|\bdeadline\b|\btoday only\b)/i;

/** One sentence, ≤ 30 words, nothing that could be a price, promise, link or deadline. */
export function acceptablePersonalisation(line: string | null | undefined): string | null {
  if (!line) return null;
  const l = line.trim().replace(/\s+/g, ' ');
  if (!l || l.length > 220) return null;
  if (l.split(' ').length > 30) return null;
  // Exactly one sentence: a single terminal mark, at the end.
  if (!/[.!?]$/.test(l) || /[.!?]\s+\S/.test(l)) return null;
  if (FORBIDDEN_IN_LINE.test(l)) return null;
  return l;
}

@Injectable()
export class ComposerService {
  private readonly logger = new Logger(ComposerService.name);

  vars(ctx: LeadContext, settings: SendingSettings, personalisation?: string | null): TemplateVars {
    const firstName = !ctx.contact.isGeneral && ctx.contact.name ? ctx.contact.name.trim().split(/\s+/)[0] : null;
    return {
      company_name: ctx.company.name,
      industry: ctx.company.industry?.name ?? 'local',
      city: ctx.company.city ?? 'your area',
      country: ctx.company.country ?? '',
      first_name_or_team: firstName ?? `${ctx.company.name} team`,
      sender_name: settings.senderName,
      sender_company: settings.companyName,
      one_line_personalisation: personalisation ?? null,
      whatsapp_link: whatsappLink(settings.waClickToChat),
    };
  }

  /** Asks the agents service for the optional one-sentence line. Never throws; null when unusable. */
  async personalise(ctx: LeadContext): Promise<string | null> {
    const env = getEnv();
    try {
      const res = await fetch(`${env.AGENTS_URL}/personalise`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-service-token': env.INTERNAL_SERVICE_TOKEN },
        body: JSON.stringify({
          company_name: ctx.company.name,
          industry: ctx.company.industry?.name ?? null,
          city: ctx.company.city,
          country: ctx.company.country,
          domain: ctx.company.domain ?? null,
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { line?: string | null };
      return acceptablePersonalisation(body.line);
    } catch (err) {
      this.logger.warn(`Personalisation unavailable: ${(err as Error).message}`);
      return null;
    }
  }

  /** Body text the person reads (no footer), for previews and the conversation log. */
  renderBody(template: Pick<Template, 'body'>, vars: TemplateVars): string {
    return renderText(template.body, vars);
  }

  email(input: {
    template: Pick<Template, 'subject' | 'body'>;
    vars: TemplateVars;
    settings: SendingSettings;
    domain: string;
    to: string;
    token: string | null;
    /** For replies in a conversation */
    subjectOverride?: string;
    bodyOverride?: string;
  }): OutboundEmail & { bodyText: string } {
    const { settings, token } = input;
    const bodyText = input.bodyOverride ?? renderText(input.template.body, input.vars);
    const subject = input.subjectOverride ?? renderSubject(input.template.subject ?? '', input.vars);
    const unsubscribePage = token ? unsubscribePageUrl(token) : null;
    // Tracked links: everything except the unsubscribe link, which must just work.
    const wrap = (url: string) => (token && url !== unsubscribePage ? clickUrl(token, url) : url);

    const footerText = [
      '--',
      `${settings.companyName} · ${settings.physicalAddress}`,
      unsubscribePage ? `Don't want these emails? Unsubscribe: ${unsubscribePage}` : null,
    ]
      .filter(Boolean)
      .join('\n');
    const text = `${rewriteLinks(bodyText, wrap)}\n\n${footerText}`;
    const footerHtml = `<p style="color:#6b7280;font-size:12px;margin-top:24px">${escape(settings.companyName)} · ${escape(settings.physicalAddress)}${
      unsubscribePage ? `<br><a href="${escape(unsubscribePage)}" style="color:#6b7280">Unsubscribe</a>` : ''
    }</p>`;
    const pixel = token ? `<img src="${escape(openPixelUrl(token))}" width="1" height="1" alt="" style="display:none">` : '';
    const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#111827">${textToHtml(bodyText, wrap)}${footerHtml}${pixel}</body></html>`;

    const replyDomain = settings.replyDomain ?? `reply.${input.domain}`;
    return {
      from: `"${settings.senderName.replace(/"/g, '')}" <${settings.fromLocalPart}@${input.domain}>`,
      to: input.to,
      replyTo: token ? replyAddress(token, replyDomain) : undefined,
      subject,
      text,
      html,
      headers: token
        ? {
            'List-Unsubscribe': `<${oneClickUnsubscribeUrl(token)}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          }
        : {},
      messageId: newMessageId(input.domain),
      tags: token ? { lp_token: token } : undefined,
      bodyText,
    };
  }

  /** Template parameters in Meta's `{{1}}…` order. Empty values become "-" (Meta rejects empty parameters). */
  whatsappParams(template: Pick<Template, 'body'>, vars: TemplateVars): { params: string[]; preview: string } {
    const { order } = toMetaBody(template.body);
    return {
      params: order.map((name) => (vars[name as keyof TemplateVars] ?? '').toString().trim() || '-'),
      preview: renderText(template.body, vars),
    };
  }
}

function escape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
