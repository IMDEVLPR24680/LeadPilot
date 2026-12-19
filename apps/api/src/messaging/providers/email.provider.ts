import { Logger } from '@nestjs/common';
import { GetEmailIdentityCommand, SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { randomBytes } from 'node:crypto';
import nodemailer, { type SendMailOptions, type Transporter } from 'nodemailer';
import { simpleParser } from 'mailparser';
import type { DnsRecordCheck } from '@leadpilot/shared';
import type { Env } from '../../config/env';
import { tokenFromReplyAddress } from '../tracking';
import { ProviderError } from './provider-error';

export interface OutboundEmail {
  /** "Name <address>" */
  from: string;
  to: string;
  replyTo?: string;
  subject: string;
  text: string;
  html?: string;
  headers?: Record<string, string>;
  /** Our own Message-ID, `<id@domain>` */
  messageId: string;
  inReplyTo?: string;
  references?: string;
  /** Delivered back with provider events (SES email tags) */
  tags?: Record<string, string>;
}

export type EmailEventType = 'send' | 'delivery' | 'delivery_delay' | 'bounce' | 'complaint' | 'reject' | 'open' | 'click' | 'reply';

export interface EmailEvent {
  eventId: string;
  type: EmailEventType;
  occurredAt: Date;
  providerMsgId?: string;
  trackingToken?: string;
  /** Bounces: permanent (hard) or not */
  permanent?: boolean;
  detail?: string;
  reply?: { from: string; subject: string; text: string; messageId?: string };
}

export interface EmailProvider {
  readonly name: 'smtp' | 'ses' | 'mock';
  send(msg: OutboundEmail): Promise<{ providerMsgId: string }>;
  /** Turns one provider notification into events. */
  handleWebhook(notification: unknown): Promise<EmailEvent[]>;
  /** DKIM status as the provider sees it. */
  verifyDomain(domain: string): Promise<DnsRecordCheck>;
}

const stripBrackets = (id: string) => id.replace(/^<|>$/g, '');

/** Builds our Message-ID: random, on the sending domain. */
export function newMessageId(domain: string): string {
  return `<${randomBytes(16).toString('hex')}@${domain}>`;
}

/** Keeps the reply itself: drops quoted history and signatures that mail clients add. */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if (/^>/.test(line)) break;
    if (/^On .+wrote:\s*$/i.test(line) || /^-{2,}\s*Original Message/i.test(line) || /^From:\s.+/i.test(line) || /^_{5,}/.test(line)) break;
    out.push(line);
  }
  return out.join('\n').trim().slice(0, 4000);
}

// ── SMTP (dev: Mailpit) ──────────────────────────────────────────────────────

export class SmtpEmailProvider implements EmailProvider {
  readonly name = 'smtp' as const;
  private readonly transport: Transporter;
  constructor(env: Env) {
    this.transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS ?? '' } : undefined,
    });
  }
  async send(msg: OutboundEmail) {
    try {
      const info = await this.transport.sendMail({ ...msg });
      return { providerMsgId: stripBrackets(info.messageId ?? msg.messageId) };
    } catch (err) {
      throw new ProviderError(`SMTP send failed: ${(err as Error).message}`, { retryable: true });
    }
  }
  async handleWebhook(): Promise<EmailEvent[]> {
    return [];
  }
  async verifyDomain(): Promise<DnsRecordCheck> {
    return { ok: null, found: [], expected: 'Not checked: the SMTP adapter is for development' };
  }
}

// ── Amazon SES ───────────────────────────────────────────────────────────────

interface SesMail {
  messageId: string;
  timestamp: string;
  destination?: string[];
  tags?: Record<string, string[]>;
  commonHeaders?: { from?: string[]; subject?: string; messageId?: string };
}
interface SesNotification {
  eventType?: string;
  notificationType?: string;
  mail: SesMail;
  bounce?: { bounceType: string; bounceSubType?: string; feedbackId?: string; timestamp?: string; bouncedRecipients?: { diagnosticCode?: string }[] };
  complaint?: { feedbackId?: string; timestamp?: string; complaintFeedbackType?: string };
  delivery?: { timestamp?: string };
  open?: { timestamp?: string };
  click?: { timestamp?: string; link?: string };
  reject?: { reason?: string };
  deliveryDelay?: { timestamp?: string; delayType?: string };
  content?: string;
}

/** One SES notification (event publishing, identity notifications or inbound mail) → events. */
export async function parseSesNotification(notification: unknown): Promise<EmailEvent[]> {
  const n = notification as SesNotification;
  if (!n?.mail?.messageId) return [];
  const kind = (n.eventType ?? n.notificationType ?? '').toLowerCase();
  const mail = n.mail;
  const base = {
    providerMsgId: mail.messageId,
    trackingToken: mail.tags?.lp_token?.[0],
  };
  const at = (t?: string) => (t ? new Date(t) : new Date(mail.timestamp));
  switch (kind) {
    case 'received': {
      const token = (mail.destination ?? []).map(tokenFromReplyAddress).find(Boolean) ?? undefined;
      const parsed = n.content ? await simpleParser(n.content) : null;
      const text = stripQuotedReply(parsed?.text ?? '');
      return [
        {
          eventId: `received:${mail.messageId}`,
          type: 'reply',
          occurredAt: at(),
          trackingToken: token,
          reply: {
            from: parsed?.from?.value?.[0]?.address ?? mail.commonHeaders?.from?.[0] ?? '',
            subject: parsed?.subject ?? mail.commonHeaders?.subject ?? '',
            text: text || '(empty reply)',
            messageId: parsed?.messageId ?? mail.commonHeaders?.messageId,
          },
        },
      ];
    }
    case 'bounce':
      return [
        {
          ...base,
          eventId: `bounce:${n.bounce?.feedbackId ?? mail.messageId}`,
          type: 'bounce',
          occurredAt: at(n.bounce?.timestamp),
          permanent: n.bounce?.bounceType === 'Permanent',
          detail: [n.bounce?.bounceType, n.bounce?.bounceSubType, n.bounce?.bouncedRecipients?.[0]?.diagnosticCode].filter(Boolean).join(' / '),
        },
      ];
    case 'complaint':
      return [
        {
          ...base,
          eventId: `complaint:${n.complaint?.feedbackId ?? mail.messageId}`,
          type: 'complaint',
          occurredAt: at(n.complaint?.timestamp),
          detail: n.complaint?.complaintFeedbackType,
        },
      ];
    case 'delivery':
      return [{ ...base, eventId: `delivery:${mail.messageId}`, type: 'delivery', occurredAt: at(n.delivery?.timestamp) }];
    case 'reject':
      return [{ ...base, eventId: `reject:${mail.messageId}`, type: 'reject', occurredAt: at(), detail: n.reject?.reason }];
    case 'deliverydelay':
      return [{ ...base, eventId: `delay:${mail.messageId}:${n.deliveryDelay?.timestamp ?? ''}`, type: 'delivery_delay', occurredAt: at(n.deliveryDelay?.timestamp) }];
    case 'send':
      return [{ ...base, eventId: `send:${mail.messageId}`, type: 'send', occurredAt: at() }];
    default:
      // Opens and clicks are tracked by LeadPilot itself, not SES.
      return [];
  }
}

export class SesEmailProvider implements EmailProvider {
  readonly name = 'ses' as const;
  private readonly client: SESv2Client;
  private readonly transport: Transporter;
  constructor(private readonly env: Env) {
    this.client = new SESv2Client({ region: env.AWS_REGION });
    this.transport = nodemailer.createTransport({ SES: { sesClient: this.client, SendEmailCommand } });
  }

  async send(msg: OutboundEmail) {
    try {
      const info = await this.transport.sendMail({
        ...msg,
        ses: {
          ...(this.env.SES_CONFIGURATION_SET ? { ConfigurationSetName: this.env.SES_CONFIGURATION_SET } : {}),
          EmailTags: Object.entries(msg.tags ?? {}).map(([Name, Value]) => ({ Name, Value })),
        },
      } as SendMailOptions);
      return { providerMsgId: String(info.response) };
    } catch (err) {
      const e = err as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } };
      const status = e.$metadata?.httpStatusCode ?? 0;
      // Throttling and server errors are worth retrying; rejected messages and bad config are not.
      throw new ProviderError(`SES send failed: ${e.name ?? ''} ${e.message ?? ''}`.trim(), {
        retryable: status >= 500 || status === 429 || e.name === 'TooManyRequestsException',
      });
    }
  }

  handleWebhook(notification: unknown): Promise<EmailEvent[]> {
    return parseSesNotification(notification);
  }

  async verifyDomain(domain: string): Promise<DnsRecordCheck> {
    try {
      const identity = await this.client.send(new GetEmailIdentityCommand({ EmailIdentity: domain }));
      const tokens = identity.DkimAttributes?.Tokens ?? [];
      return {
        ok: identity.DkimAttributes?.Status === 'SUCCESS',
        found: [`SES DKIM status: ${identity.DkimAttributes?.Status ?? 'unknown'}`],
        expected: tokens.map((t) => `${t}._domainkey.${domain} CNAME ${t}.dkim.amazonses.com`).join('\n'),
      };
    } catch (err) {
      return { ok: false, found: [], expected: `Add ${domain} as an SES identity first`, note: (err as Error).message };
    }
  }
}

// ── Mock (tests, and any real provider while DRY_RUN is on) ──────────────────

export class MockEmailProvider implements EmailProvider {
  readonly name = 'mock' as const;
  /** Everything "sent" by any mock in this process, newest last. */
  static readonly outbox: (OutboundEmail & { providerMsgId: string })[] = [];
  /** Addresses that fail permanently when sent to (tests). */
  static readonly rejecting = new Set<string>();

  async send(msg: OutboundEmail) {
    if (MockEmailProvider.rejecting.has(msg.to)) throw new ProviderError('Mock: address rejected', { retryable: false });
    const providerMsgId = `mock-${randomBytes(8).toString('hex')}`;
    MockEmailProvider.outbox.push({ ...msg, providerMsgId });
    if (MockEmailProvider.outbox.length > 1000) MockEmailProvider.outbox.shift();
    return { providerMsgId };
  }
  async handleWebhook(): Promise<EmailEvent[]> {
    return [];
  }
  async verifyDomain(): Promise<DnsRecordCheck> {
    return { ok: null, found: [], expected: 'Not checked: mock provider' };
  }
}

const LOCAL_SMTP_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'mailpit']);

/** Picks the adapter. With DRY_RUN on, nothing can leave: SES becomes the mock, and SMTP only reaches a local catcher. */
export function createEmailProvider(env: Env): EmailProvider {
  const logger = new Logger('EmailProvider');
  if (env.EMAIL_PROVIDER === 'ses') {
    if (env.DRY_RUN) {
      logger.warn('DRY_RUN is on: SES is disabled, emails go to the mock outbox.');
      return new MockEmailProvider();
    }
    return new SesEmailProvider(env);
  }
  if (env.EMAIL_PROVIDER === 'smtp') {
    if (env.DRY_RUN && !LOCAL_SMTP_HOSTS.has(env.SMTP_HOST)) {
      logger.warn(`DRY_RUN is on: SMTP host ${env.SMTP_HOST} isn't a local mail catcher, using the mock outbox.`);
      return new MockEmailProvider();
    }
    return new SmtpEmailProvider(env);
  }
  return new MockEmailProvider();
}
