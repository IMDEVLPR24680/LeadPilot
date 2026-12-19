import { Logger } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Env } from '../../config/env';
import { ProviderError } from './provider-error';

export interface TemplateSend {
  to: string;
  phoneNumberId: string;
  templateName: string;
  language: string;
  params: string[];
}
export interface TextSend {
  to: string;
  phoneNumberId: string;
  text: string;
}
export interface TemplateSubmission {
  name: string;
  language: string;
  category: 'marketing' | 'utility';
  /** Meta's positional form, `{{1}}` */
  body: string;
  examples: string[];
}
export interface RemoteTemplate {
  id: string;
  name: string;
  language: string;
  status: string;
  category?: string;
  rejectedReason?: string;
}
export interface PhoneNumberStatus {
  displayNumber: string;
  verifiedName?: string;
  qualityRating: string;
  messagingLimit?: string;
}

export type WaEvent =
  | { kind: 'message'; eventId: string; providerMsgId: string; from: string; profileName?: string; text: string; occurredAt: Date; phoneNumberId?: string }
  | { kind: 'status'; eventId: string; providerMsgId: string; status: 'sent' | 'delivered' | 'read' | 'failed'; errorCode?: number; errorTitle?: string; occurredAt: Date }
  | { kind: 'template_status'; eventId: string; externalId: string; name: string; language?: string; status: string; reason?: string; occurredAt: Date }
  | { kind: 'quality'; eventId: string; displayNumber: string; event: string; currentLimit?: string; occurredAt: Date };

export interface WhatsappProvider {
  readonly name: 'meta' | 'mock';
  sendTemplate(msg: TemplateSend): Promise<{ providerMsgId: string }>;
  /** Free text: only inside the 24-hour window (the caller checks it). */
  sendText(msg: TextSend): Promise<{ providerMsgId: string }>;
  handleWebhook(payload: unknown): WaEvent[];
  submitTemplate(t: TemplateSubmission): Promise<{ id: string; status: string }>;
  syncTemplates(): Promise<RemoteTemplate[]>;
  getPhoneNumber(phoneNumberId: string): Promise<PhoneNumberStatus>;
}

/** Meta's X-Hub-Signature-256: `sha256=` + HMAC-SHA256(app secret, raw body). */
export function metaSignature(rawBody: Buffer | string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

export function verifyMetaSignature(rawBody: Buffer | undefined, header: string | undefined, secret: string): boolean {
  if (!rawBody || !header) return false;
  const expected = Buffer.from(metaSignature(rawBody, secret));
  const given = Buffer.from(header);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

const toE164 = (waId: string) => (waId.startsWith('+') ? waId : `+${waId}`);
const fromUnix = (ts?: string | number) => (ts ? new Date(Number(ts) * 1000) : new Date());

interface MetaMessage {
  id: string;
  from: string;
  timestamp?: string;
  type: string;
  text?: { body?: string };
  button?: { text?: string };
  interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
}
interface MetaStatus {
  id: string;
  status: string;
  timestamp?: string;
  errors?: { code?: number; title?: string; message?: string }[];
}
interface MetaValue {
  metadata?: { phone_number_id?: string };
  contacts?: { profile?: { name?: string }; wa_id?: string }[];
  messages?: MetaMessage[];
  statuses?: MetaStatus[];
  message_template_id?: string | number;
  message_template_name?: string;
  message_template_language?: string;
  event?: string;
  reason?: string;
  display_phone_number?: string;
  current_limit?: string;
}
interface MetaWebhook {
  object?: string;
  entry?: { id?: string; changes?: { field?: string; value?: MetaValue }[] }[];
}

/** Meta webhook → events. Shared by the real adapter and the mock (the simulator sends Meta-shaped payloads). */
export function parseMetaWebhook(payload: unknown): WaEvent[] {
  const body = payload as MetaWebhook;
  const events: WaEvent[] = [];
  for (const entry of body?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v: MetaValue = change.value ?? {};
      if (change.field === 'messages') {
        const profile = v.contacts?.[0];
        for (const m of v.messages ?? []) {
          const text =
            m.type === 'text'
              ? m.text?.body
              : m.type === 'button'
                ? m.button?.text
                : m.type === 'interactive'
                  ? (m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title)
                  : `[${m.type}]`;
          events.push({
            kind: 'message',
            eventId: `in:${m.id}`,
            providerMsgId: m.id,
            from: toE164(m.from),
            profileName: profile?.profile?.name,
            text: String(text ?? '').slice(0, 4096),
            occurredAt: fromUnix(m.timestamp),
            phoneNumberId: v.metadata?.phone_number_id,
          });
        }
        for (const s of v.statuses ?? []) {
          if (s.status !== 'sent' && s.status !== 'delivered' && s.status !== 'read' && s.status !== 'failed') continue;
          events.push({
            kind: 'status',
            eventId: `${s.id}:${s.status}`,
            providerMsgId: s.id,
            status: s.status,
            errorCode: s.errors?.[0]?.code,
            errorTitle: s.errors?.[0]?.title ?? s.errors?.[0]?.message,
            occurredAt: fromUnix(s.timestamp),
          });
        }
      } else if (change.field === 'message_template_status_update') {
        events.push({
          kind: 'template_status',
          eventId: `tpl:${v.message_template_id}:${v.event}:${entry.id ?? ''}:${v.reason ?? ''}`,
          externalId: String(v.message_template_id),
          name: v.message_template_name ?? '',
          language: v.message_template_language,
          status: String(v.event),
          reason: v.reason && v.reason !== 'NONE' ? v.reason : undefined,
          occurredAt: new Date(),
        });
      } else if (change.field === 'phone_number_quality_update') {
        events.push({
          kind: 'quality',
          eventId: `quality:${v.display_phone_number}:${v.event}:${v.current_limit ?? ''}:${Math.floor(Date.now() / 60_000)}`,
          displayNumber: toE164(String(v.display_phone_number).replace(/\D/g, '')),
          event: String(v.event),
          currentLimit: v.current_limit,
          occurredAt: new Date(),
        });
      }
    }
  }
  return events;
}

/** Meta error codes that won't succeed on retry. */
const PERMANENT_META_CODES = new Set([100, 131008, 131009, 131026, 131030, 131045, 131047, 131050, 131051, 132000, 132001, 132005, 132007, 132012, 132015, 132016, 133010]);

export class MetaWhatsappProvider implements WhatsappProvider {
  readonly name = 'meta' as const;
  constructor(private readonly env: Env) {}

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    if (!this.env.META_ACCESS_TOKEN) throw new ProviderError('META_ACCESS_TOKEN is not set', { retryable: false });
    const res = await fetch(`https://graph.facebook.com/${this.env.META_GRAPH_VERSION}/${path}`, {
      method,
      headers: { authorization: `Bearer ${this.env.META_ACCESS_TOKEN}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    }).catch((err: Error) => {
      throw new ProviderError(`Meta unreachable: ${err.message}`, { retryable: true });
    });
    const json = (await res.json().catch(() => ({}))) as { error?: { code?: number; message?: string } } & T;
    if (!res.ok) {
      const code = json.error?.code;
      const retryable = res.status >= 500 || res.status === 429 || code === 130429 || code === 131056 || !(code && PERMANENT_META_CODES.has(code));
      throw new ProviderError(`Meta error ${code ?? res.status}: ${json.error?.message ?? res.statusText}`, { retryable: retryable && res.status !== 400, code: code ? String(code) : undefined });
    }
    return json;
  }

  async sendTemplate(m: TemplateSend) {
    const res = await this.call<{ messages: { id: string }[] }>('POST', `${m.phoneNumberId}/messages`, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: m.to.replace(/^\+/, ''),
      type: 'template',
      template: {
        name: m.templateName,
        language: { code: m.language },
        components: m.params.length ? [{ type: 'body', parameters: m.params.map((text) => ({ type: 'text', text })) }] : [],
      },
    });
    return { providerMsgId: res.messages[0]!.id };
  }

  async sendText(m: TextSend) {
    const res = await this.call<{ messages: { id: string }[] }>('POST', `${m.phoneNumberId}/messages`, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: m.to.replace(/^\+/, ''),
      type: 'text',
      text: { body: m.text, preview_url: false },
    });
    return { providerMsgId: res.messages[0]!.id };
  }

  handleWebhook(payload: unknown) {
    return parseMetaWebhook(payload);
  }

  private waba(): string {
    if (!this.env.META_WABA_ID) throw new ProviderError('META_WABA_ID is not set', { retryable: false });
    return this.env.META_WABA_ID;
  }

  async submitTemplate(t: TemplateSubmission) {
    const res = await this.call<{ id: string; status: string }>('POST', `${this.waba()}/message_templates`, {
      name: t.name,
      language: t.language,
      category: t.category.toUpperCase(),
      components: [{ type: 'BODY', text: t.body, ...(t.examples.length ? { example: { body_text: [t.examples] } } : {}) }],
    });
    return { id: res.id, status: res.status };
  }

  async syncTemplates() {
    const out: RemoteTemplate[] = [];
    let path: string | null = `${this.waba()}/message_templates?fields=id,name,language,status,category,rejected_reason&limit=100`;
    for (let page = 0; path && page < 20; page++) {
      const res: { data: { id: string; name: string; language: string; status: string; category?: string; rejected_reason?: string }[]; paging?: { cursors?: { after?: string }; next?: string } } =
        await this.call('GET', path);
      out.push(...res.data.map((d) => ({ id: d.id, name: d.name, language: d.language, status: d.status, category: d.category, rejectedReason: d.rejected_reason })));
      const after = res.paging?.next ? res.paging.cursors?.after : undefined;
      path = after ? `${this.waba()}/message_templates?fields=id,name,language,status,category,rejected_reason&limit=100&after=${after}` : null;
    }
    return out;
  }

  async getPhoneNumber(phoneNumberId: string) {
    const r = await this.call<{ display_phone_number: string; verified_name?: string; quality_rating?: string; messaging_limit_tier?: string }>(
      'GET',
      `${phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier`,
    );
    return {
      displayNumber: toE164(r.display_phone_number.replace(/\D/g, '')),
      verifiedName: r.verified_name,
      qualityRating: r.quality_rating ?? 'UNKNOWN',
      messagingLimit: r.messaging_limit_tier,
    };
  }
}

export class MockWhatsappProvider implements WhatsappProvider {
  readonly name = 'mock' as const;
  static readonly outbox: ({ kind: 'template'; providerMsgId: string } & TemplateSend | { kind: 'text'; providerMsgId: string } & TextSend)[] = [];
  static readonly templates = new Map<string, RemoteTemplate>();
  /** Numbers that aren't on WhatsApp (tests). */
  static readonly unreachable = new Set<string>();
  static quality = 'GREEN';

  private id() {
    return `wamid.mock${randomBytes(10).toString('hex')}`;
  }
  async sendTemplate(m: TemplateSend) {
    if (MockWhatsappProvider.unreachable.has(m.to)) throw new ProviderError('Meta error 131026: Message undeliverable', { retryable: false, code: '131026' });
    const providerMsgId = this.id();
    MockWhatsappProvider.outbox.push({ kind: 'template', providerMsgId, ...m });
    return { providerMsgId };
  }
  async sendText(m: TextSend) {
    const providerMsgId = this.id();
    MockWhatsappProvider.outbox.push({ kind: 'text', providerMsgId, ...m });
    return { providerMsgId };
  }
  handleWebhook(payload: unknown) {
    return parseMetaWebhook(payload);
  }
  /** The mock approves straight away, so the demo can use the template. */
  async submitTemplate(t: TemplateSubmission) {
    const id = `mock-tpl-${t.name}-${t.language}`;
    MockWhatsappProvider.templates.set(id, { id, name: t.name, language: t.language, status: 'APPROVED', category: t.category.toUpperCase() });
    return { id, status: 'APPROVED' };
  }
  async syncTemplates() {
    return [...MockWhatsappProvider.templates.values()];
  }
  async getPhoneNumber() {
    return { displayNumber: '+15550100001', verifiedName: 'LeadPilot Demo', qualityRating: MockWhatsappProvider.quality, messagingLimit: 'TIER_250' };
  }
}

export function createWhatsappProvider(env: Env): WhatsappProvider {
  if (env.WHATSAPP_PROVIDER === 'meta') {
    if (env.DRY_RUN) {
      new Logger('WhatsappProvider').warn('DRY_RUN is on: Meta is disabled, WhatsApp messages go to the mock outbox.');
      return new MockWhatsappProvider();
    }
    return new MetaWhatsappProvider(env);
  }
  return new MockWhatsappProvider();
}
