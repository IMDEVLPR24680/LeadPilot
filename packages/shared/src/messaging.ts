import { z } from 'zod';
import { paginationQuerySchema, uuidSchema } from './schemas';

// ── Enums and constants ──────────────────────────────────────────────────────

export const SEND_CHANNELS = ['email', 'whatsapp'] as const;
export type SendChannel = (typeof SEND_CHANNELS)[number];

export const CAMPAIGN_STATUSES = ['draft', 'launching', 'scheduled', 'running', 'paused', 'completed', 'cancelled'] as const;
export type CampaignStatusValue = (typeof CAMPAIGN_STATUSES)[number];

export const RECIPIENT_STATUSES = [
  'pending',
  'queued',
  'sent',
  'delivered',
  'failed',
  'bounced',
  'skipped_suppressed',
  'skipped_no_consent',
  'skipped_no_address',
] as const;
export type RecipientStatusValue = (typeof RECIPIENT_STATUSES)[number];

export const WA_TEMPLATE_STATUSES = ['pending', 'approved', 'rejected', 'paused', 'disabled'] as const;
export const WA_CATEGORIES = ['marketing', 'utility'] as const;
export const CONSENT_MODES = ['opt_out_ok', 'consent_required', 'blocked'] as const;
export type ConsentModeValue = (typeof CONSENT_MODES)[number];
export const OPT_IN_STATUSES = ['unknown', 'opted_in', 'opted_out'] as const;
export type OptInStatusValue = (typeof OPT_IN_STATUSES)[number];
export const CONVERSATION_STATUSES = ['open', 'escalated', 'handed_over', 'closed', 'opted_out'] as const;

/** Variables a template may use. Unknown `{{names}}` are rejected when a template is saved. */
export const TEMPLATE_VARIABLES = [
  'company_name',
  'industry',
  'city',
  'country',
  'first_name_or_team',
  'sender_name',
  'sender_company',
  'one_line_personalisation',
  'whatsapp_link',
] as const;
export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];

/** Text an admin must replace before a template can be used for real sends. */
export const TEMPLATE_PLACEHOLDER_MARK = '[edit:';

/** Auto-pause thresholds (brief rule 4). */
export const BOUNCE_PAUSE_RATE = 0.05;
export const COMPLAINT_PAUSE_RATE = 0.001;
/** Bounce rate is only judged after this many sends. */
export const BOUNCE_MIN_SAMPLE = 20;

/** WhatsApp customer-service window. */
export const WA_WINDOW_HOURS = 24;

const countrySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/, 'Use a two-letter country code, e.g. PK');
const e164Schema = z.string().trim().regex(/^\+[1-9]\d{6,14}$/, 'Use E.164 form, e.g. +922134567890');
const hostnameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{1,253}$)([a-z0-9](-?[a-z0-9])*\.)+[a-z]{2,63}$/, 'Use a domain name, e.g. mail.example.com');
const timezoneSchema = z
  .string()
  .trim()
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Unknown time zone');

// ── Templates ────────────────────────────────────────────────────────────────

const templateFields = {
  channel: z.enum(SEND_CHANNELS),
  industryId: uuidSchema.nullable().optional(),
  name: z.string().trim().min(2).max(100),
  subject: z.string().trim().min(1).max(200).nullable().optional(),
  body: z.string().trim().min(1).max(5000),
  personalise: z.boolean().optional(),
  waTemplateName: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]{1,512}$/, 'Lower case letters, digits and underscores only')
    .nullable()
    .optional(),
  waLanguage: z
    .string()
    .trim()
    .regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, 'A WhatsApp language code, e.g. en or en_US')
    .nullable()
    .optional(),
  waCategory: z.enum(WA_CATEGORIES).nullable().optional(),
  active: z.boolean().optional(),
};

export const templateCreateSchema = z.object(templateFields).superRefine((t, ctx) => {
  if (t.channel === 'email' && !t.subject) ctx.addIssue({ code: 'custom', path: ['subject'], message: 'Email templates need a subject' });
  if (t.channel === 'whatsapp') {
    for (const f of ['waTemplateName', 'waLanguage', 'waCategory'] as const) {
      if (!t[f]) ctx.addIssue({ code: 'custom', path: [f], message: 'Required for WhatsApp templates' });
    }
  }
});
export type TemplateCreate = z.infer<typeof templateCreateSchema>;
export const templateUpdateSchema = z.object(templateFields).omit({ channel: true }).partial();
export type TemplateUpdate = z.infer<typeof templateUpdateSchema>;

export const templatePreviewSchema = z.object({ companyId: uuidSchema.optional() });

export interface TemplateItem {
  id: string;
  channel: SendChannel;
  industry: { id: string; name: string } | null;
  name: string;
  subject: string | null;
  body: string;
  variables: string[];
  personalise: boolean;
  waTemplateName: string | null;
  waLanguage: string | null;
  waCategory: string | null;
  waStatus: (typeof WA_TEMPLATE_STATUSES)[number] | null;
  waRejectedReason: string | null;
  active: boolean;
  hasPlaceholders: boolean;
  updatedAt: string;
}

export interface TemplatePreview {
  subject: string | null;
  text: string;
  html: string | null;
  sample: { companyName: string; contact: string | null } | null;
}

// ── Campaigns ────────────────────────────────────────────────────────────────

export const AUDIENCE_STATUSES = ['new', 'active', 'contacted', 'qualified'] as const;

export const audienceSchema = z.object({
  industryIds: z.array(uuidSchema).max(50).default([]),
  countries: z.array(countrySchema).max(250).default([]),
  cities: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
  statuses: z.array(z.enum(AUDIENCE_STATUSES)).min(1).default(['new', 'active']),
  minConfidence: z.number().min(0).max(1).default(0),
  /** Leave out anyone this channel reached in the last N days (0 = don't). */
  excludeContactedDays: z.number().int().min(0).max(365).default(30),
});
export type Audience = z.infer<typeof audienceSchema>;

export const sendWindowSchema = z
  .object({
    /** ISO weekdays, Monday = 1 */
    days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
    startHour: z.number().int().min(0).max(23),
    endHour: z.number().int().min(1).max(24),
  })
  .refine((w) => w.startHour < w.endHour, { message: 'The window must end after it starts', path: ['endHour'] });
export type SendWindow = z.infer<typeof sendWindowSchema>;

export const throttleSchema = z.object({
  perMinute: z.number().int().min(1).max(60).default(5),
  perDay: z.number().int().min(1).max(10000).default(100),
});
export type Throttle = z.infer<typeof throttleSchema>;

const campaignFields = {
  name: z.string().trim().min(2).max(120),
  channel: z.enum(SEND_CHANNELS),
  templateId: uuidSchema,
  audience: audienceSchema,
  startAt: z.iso.datetime({ offset: true }).nullable().optional(),
  timezone: timezoneSchema,
  sendWindow: sendWindowSchema.nullable().optional(),
  throttle: throttleSchema,
  sendingDomainId: uuidSchema.nullable().optional(),
  waNumberId: uuidSchema.nullable().optional(),
};
export const campaignCreateSchema = z.object({
  ...campaignFields,
  audience: audienceSchema.default(audienceSchema.parse({})),
  timezone: timezoneSchema.default('UTC'),
  throttle: throttleSchema.default(throttleSchema.parse({})),
});
export type CampaignCreate = z.infer<typeof campaignCreateSchema>;
/** No defaults here: a field left out of a PATCH must stay as it is. */
export const campaignUpdateSchema = z.object(campaignFields).omit({ channel: true }).partial();
export type CampaignUpdate = z.infer<typeof campaignUpdateSchema>;

/** What-if for the campaign builder: counts, skips and a rendered sample, before saving. */
export const audiencePreviewSchema = z.object({
  channel: z.enum(SEND_CHANNELS),
  templateId: uuidSchema,
  audience: audienceSchema.default(audienceSchema.parse({})),
  sendingDomainId: uuidSchema.nullable().optional(),
  waNumberId: uuidSchema.nullable().optional(),
});
export type AudiencePreviewInput = z.infer<typeof audiencePreviewSchema>;

export const templateListQuerySchema = z.object({ channel: z.enum(SEND_CHANNELS).optional() });

export const campaignListQuerySchema = paginationQuerySchema.extend({
  status: z.enum(CAMPAIGN_STATUSES).optional(),
  channel: z.enum(SEND_CHANNELS).optional(),
});
export const recipientListQuerySchema = paginationQuerySchema.extend({
  status: z.enum(RECIPIENT_STATUSES).optional(),
});

export interface CampaignStats {
  total: number;
  pending: number;
  queued: number;
  sent: number;
  delivered: number;
  read: number;
  opened: number;
  clicked: number;
  replied: number;
  bounced: number;
  complained: number;
  unsubscribed: number;
  failed: number;
  skipped: { suppressed: number; noConsent: number; noAddress: number };
  bounceRate: number;
  complaintRate: number;
}

export interface CampaignItem {
  id: string;
  name: string;
  channel: SendChannel;
  status: CampaignStatusValue;
  pausedReason: string | null;
  template: { id: string; name: string };
  audience: Audience;
  startAt: string | null;
  timezone: string;
  sendWindow: SendWindow | null;
  throttle: Throttle;
  sendingDomain: { id: string; domain: string } | null;
  waNumber: { id: string; displayNumber: string } | null;
  owner: { id: string; name: string };
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  stats: CampaignStats;
}

export interface AudiencePreview {
  companies: number;
  recipients: number;
  willSend: number;
  skipped: { suppressed: number; noConsent: number; noAddress: number; recentlyContacted: number };
  sample: TemplatePreview | null;
  warnings: string[];
}

export interface RecipientItem {
  contactId: string;
  companyId: string;
  companyName: string;
  contactName: string | null;
  address: string | null;
  status: RecipientStatusValue;
  skipReason: string | null;
  failureReason: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  openedAt: string | null;
  clickedAt: string | null;
  repliedAt: string | null;
  bounced: boolean;
  complained: boolean;
  unsubscribed: boolean;
  trackingToken: string;
}

// ── Conversations ────────────────────────────────────────────────────────────

export const conversationListQuerySchema = paginationQuerySchema.extend({
  channel: z.enum(SEND_CHANNELS).optional(),
  status: z.enum(CONVERSATION_STATUSES).optional(),
  /** Only conversations with an AI draft waiting for review. */
  drafts: z.enum(['true', 'false']).optional(),
});

export const conversationReplySchema = z
  .object({
    text: z.string().trim().min(1).max(4096).optional(),
    templateId: uuidSchema.optional(),
  })
  .refine((r) => Boolean(r.text) !== Boolean(r.templateId), { message: 'Send either text or a template' });
export type ConversationReply = z.infer<typeof conversationReplySchema>;

export interface ConversationListItem {
  id: string;
  channel: SendChannel;
  status: (typeof CONVERSATION_STATUSES)[number];
  contact: { id: string; name: string | null; address: string | null };
  company: { id: string; name: string };
  subject: string | null;
  lastMessage: { body: string; direction: 'inbound' | 'outbound'; createdAt: string } | null;
  lastInboundAt: string | null;
  waWindowExpiresAt: string | null;
  assignedAgent: 'cro' | 'user';
  assignedUser: { id: string; name: string } | null;
  escalationReason: string | null;
  score: number | null;
  hasDraft: boolean;
}

export interface MessageItem {
  id: string;
  direction: 'inbound' | 'outbound';
  body: string;
  status: string | null;
  error: string | null;
  aiGenerated: boolean;
  template: { id: string; name: string } | null;
  campaign: { id: string; name: string } | null;
  sentBy: { id: string; name: string } | null;
  createdAt: string;
}

export interface ConversationDetail extends ConversationListItem {
  messages: MessageItem[];
  suppressed: boolean;
  waOptInStatus: OptInStatusValue;
  draft: import('./cro').AiDraft | null;
  qualification: import('./cro').QualificationItem | null;
  crmLeadId: string | null;
}

// ── Suppression ──────────────────────────────────────────────────────────────

export const suppressionListQuerySchema = paginationQuerySchema.extend({
  channel: z.enum(SEND_CHANNELS).optional(),
});
export const suppressionCreateSchema = z.object({
  /** An email address or an E.164 phone number; it's added for every channel that uses it. */
  value: z.string().trim().min(3).max(320),
  country: countrySchema.optional(),
  note: z.string().trim().max(200).optional(),
});

export interface SuppressionItem {
  id: string;
  channel: SendChannel;
  reason: string;
  source: string | null;
  contact: { id: string; name: string | null; companyName: string } | null;
  createdAt: string;
}

// ── Channels (sending settings) ──────────────────────────────────────────────

export const sendingSettingsSchema = z.object({
  senderName: z.string().trim().min(2).max(100),
  companyName: z.string().trim().min(2).max(150),
  physicalAddress: z.string().trim().min(10).max(300),
  fromLocalPart: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]{1,64}$/, 'Letters, digits, dots, dashes and underscores'),
  replyDomain: hostnameSchema.nullable().optional(),
  waClickToChat: e164Schema.nullable().optional(),
  defaultDomainId: uuidSchema.nullable().optional(),
  defaultWaNumberId: uuidSchema.nullable().optional(),
});
export type SendingSettingsInput = z.infer<typeof sendingSettingsSchema>;

export interface SendingSettingsItem extends SendingSettingsInput {
  configured: boolean;
  dryRun: boolean;
  emailProvider: string;
  whatsappProvider: string;
}

export const sendingDomainCreateSchema = z.object({
  domain: hostnameSchema,
  provider: z.enum(['ses', 'smtp', 'mock']).default('ses'),
  hourlyCap: z.number().int().min(1).max(10000).default(20),
  dailyCap: z.number().int().min(1).max(100000).default(100),
});
export const sendingDomainUpdateSchema = sendingDomainCreateSchema.omit({ domain: true }).partial();

export interface DnsRecordCheck {
  ok: boolean | null;
  found: string[];
  expected: string;
  note?: string;
}
export interface SendingDomainItem {
  id: string;
  domain: string;
  provider: string;
  spfOk: boolean | null;
  dkimOk: boolean | null;
  dmarcOk: boolean | null;
  verified: boolean;
  details: { spf?: DnsRecordCheck; dkim?: DnsRecordCheck; dmarc?: DnsRecordCheck } | null;
  checkedAt: string | null;
  hourlyCap: number;
  dailyCap: number;
}

export const waNumberCreateSchema = z.object({
  phoneNumberId: z.string().trim().min(1).max(64),
  displayNumber: e164Schema,
  verifiedName: z.string().trim().max(120).nullable().optional(),
  hourlyCap: z.number().int().min(1).max(10000).default(30),
  dailyCap: z.number().int().min(1).max(100000).default(250),
});
export const waNumberUpdateSchema = waNumberCreateSchema.omit({ phoneNumberId: true }).partial();
export interface WaNumberItem {
  id: string;
  phoneNumberId: string;
  displayNumber: string;
  verifiedName: string | null;
  qualityRating: string;
  messagingLimit: string | null;
  status: string;
  hourlyCap: number;
  dailyCap: number;
}

export const consentRuleSchema = z.object({
  country: z.union([z.literal('*'), countrySchema]),
  channel: z.enum(SEND_CHANNELS),
  mode: z.enum(CONSENT_MODES),
  note: z.string().trim().max(300).nullable().optional(),
});
export const consentRulesSchema = z.object({ rules: z.array(consentRuleSchema).max(600) });
export type ConsentRuleInput = z.infer<typeof consentRuleSchema>;

export const optOutKeywordsSchema = z.object({
  keywords: z
    .array(z.object({ keyword: z.string().trim().min(1).max(60), language: z.enum(['en', 'ur', 'roman_ur', 'other']) }))
    .min(1)
    .max(300),
});

// ── Contacts ─────────────────────────────────────────────────────────────────

const contactFields = {
  name: z.string().trim().max(120).nullable().optional(),
  role: z.string().trim().max(120).nullable().optional(),
  email: z.email().trim().toLowerCase().nullable().optional(),
  phoneE164: e164Schema.nullable().optional(),
  optInStatus: z.enum(OPT_IN_STATUSES).optional(),
  optInSource: z.string().trim().max(200).nullable().optional(),
  waOptInStatus: z.enum(OPT_IN_STATUSES).optional(),
  waOptInSource: z.string().trim().max(200).nullable().optional(),
};
const optInNeedsSource = (c: { optInStatus?: string; optInSource?: string | null; waOptInStatus?: string; waOptInSource?: string | null }, ctx: z.RefinementCtx) => {
  if (c.optInStatus === 'opted_in' && !c.optInSource) ctx.addIssue({ code: 'custom', path: ['optInSource'], message: 'Say how they opted in' });
  if (c.waOptInStatus === 'opted_in' && !c.waOptInSource) ctx.addIssue({ code: 'custom', path: ['waOptInSource'], message: 'Say how they opted in' });
};
export const contactCreateSchema = z.object(contactFields).superRefine(optInNeedsSource);
export const contactUpdateSchema = z.object(contactFields).partial().superRefine(optInNeedsSource);
export type ContactInput = z.infer<typeof contactCreateSchema>;

// ── Public unsubscribe page ──────────────────────────────────────────────────

export interface UnsubscribeInfo {
  companyName: string;
  senderCompany: string;
  maskedAddress: string;
  unsubscribed: boolean;
  whatsappOptIn: boolean;
  canOptInWhatsapp: boolean;
}
export const preferencesSchema = z.object({ whatsappOptIn: z.boolean() });

// ── Dev simulators ───────────────────────────────────────────────────────────

export const simulateEmailSchema = z.object({
  trackingToken: z.string().min(8).max(100),
  type: z.enum(['delivery', 'bounce', 'complaint', 'open', 'click', 'reply']),
  text: z.string().max(4000).optional(),
});
export const simulateWhatsappSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message'), from: e164Schema, text: z.string().min(1).max(4096), profileName: z.string().max(100).optional() }),
  z.object({ type: z.literal('status'), providerMsgId: z.string().min(1), status: z.enum(['sent', 'delivered', 'read', 'failed']), errorCode: z.number().int().optional() }),
  z.object({ type: z.literal('quality'), phoneNumberId: z.string().min(1), rating: z.enum(['GREEN', 'YELLOW', 'RED']) }),
]);
export type SimulateWhatsapp = z.infer<typeof simulateWhatsappSchema>;

// ── Opt-out keywords ─────────────────────────────────────────────────────────

/** Words that don't change the meaning of a short opt-out message ("STOP please", "unsubscribe me"). */
const OPT_OUT_FILLER = new Set(['please', 'pls', 'plz', 'kindly', 'thanks', 'thank', 'you', 'now', 'me', 'ji', 'sir', 'madam', 'asap', 'شکریہ', 'مہربانی', 'برائے', 'جی']);

/** Lower case, no diacritics, no punctuation, single spaces; Arabic letter forms folded to Urdu ones. */
export function normaliseOptOutText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * True when the whole message is an opt-out keyword, optionally with filler words
 * ("STOP", "please stop", "band karo"). Longer messages that merely contain a keyword
 * ("stop by our booth") are left to the CRO agent.
 */
export function isOptOutMessage(text: string, keywords: readonly string[]): boolean {
  const n = normaliseOptOutText(text);
  if (!n || n.length > 80) return false;
  const set = new Set(keywords.map(normaliseOptOutText));
  if (set.has(n)) return true;
  const stripped = n
    .split(' ')
    .filter((w) => !OPT_OUT_FILLER.has(w))
    .join(' ');
  return stripped.length > 0 && set.has(stripped);
}

export const DEFAULT_OPT_OUT_KEYWORDS: { keyword: string; language: 'en' | 'ur' | 'roman_ur' }[] = [
  ...['stop', 'stop all', 'unsubscribe', 'unsub', 'opt out', 'optout', 'cancel', 'end', 'quit', 'remove', 'remove me', 'stop messaging', 'stop sending', 'dont message', 'do not message', 'dont contact', 'do not contact'].map(
    (keyword) => ({ keyword, language: 'en' as const }),
  ),
  ...['بند کریں', 'بند کرو', 'بند', 'ان سبسکرائب', 'مت بھیجیں', 'مت بھیجو', 'روکیں', 'میسج مت کریں'].map((keyword) => ({ keyword, language: 'ur' as const })),
  ...['band karo', 'band karein', 'band kro', 'band kar do', 'mat bhejo', 'mat bhejein', 'message mat karo', 'msg mat karo', 'msg na karo'].map(
    (keyword) => ({ keyword, language: 'roman_ur' as const }),
  ),
];

/** Conservative defaults, agreed for Phase 3. Not legal advice: have them checked before live sends. */
export const DEFAULT_CONSENT_RULES: { country: string; channel: SendChannel; mode: ConsentModeValue; note: string }[] = [
  { country: '*', channel: 'email', mode: 'consent_required', note: 'Default for countries not listed: only contacts who opted in.' },
  { country: '*', channel: 'whatsapp', mode: 'consent_required', note: 'Meta policy: WhatsApp always needs opt-in, whatever this says.' },
  { country: 'PK', channel: 'email', mode: 'opt_out_ok', note: 'PECA 2016 s.25: direct marketing must offer an unsubscribe option. Please verify.' },
  { country: 'US', channel: 'email', mode: 'opt_out_ok', note: 'CAN-SPAM: opt-out model with address and working unsubscribe. Please verify.' },
  { country: 'GB', channel: 'email', mode: 'opt_out_ok', note: 'PECR: corporate subscribers may be emailed with an opt-out; sole traders need consent. Please verify.' },
  { country: 'DE', channel: 'email', mode: 'consent_required', note: 'UWG §7: prior consent expected for marketing email, also B2B.' },
];
