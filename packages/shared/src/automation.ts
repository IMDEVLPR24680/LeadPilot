import { z } from 'zod';
import { uuidSchema } from './schemas';

// ── Triggers ────────────────────────────────────────────────────────────────

/** Events the rule engine reacts to (brief §6.5). */
export const AUTOMATION_EVENTS = [
  'lead.created',
  'lead.categorised',
  'email.opened',
  'email.clicked',
  'email.replied',
  'wa.replied',
  'lead.qualified',
  'lead.no_response',
] as const;
export type AutomationEventType = (typeof AUTOMATION_EVENTS)[number];

export const EVENT_LABELS: Record<AutomationEventType, string> = {
  'lead.created': 'A lead is added',
  'lead.categorised': 'A lead gets an industry',
  'email.opened': 'An email is opened',
  'email.clicked': 'A link in an email is clicked',
  'email.replied': 'Someone replies by email',
  'wa.replied': 'Someone replies on WhatsApp',
  'lead.qualified': 'The CRO agent hands a lead over',
  'lead.no_response': 'No reply for some days',
};

export const triggerSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('event'),
    event: z.enum(AUTOMATION_EVENTS),
    /** lead.no_response only: days since our last message */
    days: z.number().int().min(1).max(90).optional(),
    /** lead.no_response only: which channel we wrote on ('' = either) */
    channel: z.enum(['email', 'whatsapp', '']).optional(),
  }),
  z.object({
    type: z.literal('time'),
    /** 5-field cron in the business time zone */
    cron: z.string().trim().min(9).max(100),
  }),
]);
export type AutomationTrigger = z.infer<typeof triggerSchema>;

// ── Conditions ──────────────────────────────────────────────────────────────

export const CONDITION_FIELDS = {
  industry: { label: 'Industry', kind: 'id' },
  country: { label: 'Country', kind: 'text' },
  city: { label: 'City', kind: 'text' },
  lead_status: { label: 'Lead status', kind: 'text' },
  tags: { label: 'Tags', kind: 'list' },
  source: { label: 'Source', kind: 'id' },
  channel: { label: 'Conversation channel', kind: 'text' },
  campaign: { label: 'Campaign', kind: 'id' },
  conversation_status: { label: 'Conversation status', kind: 'text' },
  score: { label: 'Qualification score', kind: 'number' },
  crm_stage: { label: 'CRM stage', kind: 'text' },
  wa_opt_in: { label: 'WhatsApp opt-in', kind: 'text' },
  has_email: { label: 'Has an email address', kind: 'bool' },
  has_phone: { label: 'Has a phone number', kind: 'bool' },
  unanswered_followups: { label: 'Unanswered follow-ups', kind: 'number' },
  days_since_created: { label: 'Days since the lead was added', kind: 'number' },
} as const;
export type ConditionField = keyof typeof CONDITION_FIELDS;
export const CONDITION_FIELD_KEYS = Object.keys(CONDITION_FIELDS) as [ConditionField, ...ConditionField[]];

export const CONDITION_OPS = ['is', 'is_not', 'in', 'not_in', 'gte', 'lte', 'contains', 'is_set', 'is_not_set'] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];
export const OP_LABELS: Record<ConditionOp, string> = {
  is: 'is',
  is_not: 'is not',
  in: 'is one of',
  not_in: 'is none of',
  gte: 'is at least',
  lte: 'is at most',
  contains: 'contains',
  is_set: 'is set',
  is_not_set: 'is not set',
};

export const conditionSchema = z.object({
  field: z.enum(CONDITION_FIELD_KEYS),
  op: z.enum(CONDITION_OPS),
  value: z.union([z.string().max(200), z.number(), z.boolean(), z.array(z.string().max(200)).max(50)]).optional(),
});
export type Condition = z.infer<typeof conditionSchema>;

export const conditionGroupSchema = z.object({
  match: z.enum(['all', 'any']).default('all'),
  conditions: z.array(conditionSchema).max(20).default([]),
});
export type ConditionGroup = z.infer<typeof conditionGroupSchema>;

/** Everything a condition can look at, for one lead / contact / conversation. */
export interface AutomationFacts {
  industry: string | null;
  country: string | null;
  city: string | null;
  lead_status: string | null;
  tags: string[];
  source: string | null;
  channel: string | null;
  campaign: string | null;
  conversation_status: string | null;
  score: number | null;
  crm_stage: string | null;
  wa_opt_in: string | null;
  has_email: boolean;
  has_phone: boolean;
  unanswered_followups: number;
  days_since_created: number;
}

function norm(v: unknown): string {
  return String(v ?? '').trim().toLowerCase();
}

/** Pure: does one condition hold for these facts? */
export function checkCondition(c: Condition, facts: AutomationFacts): boolean {
  const actual = facts[c.field];
  const list = Array.isArray(c.value) ? c.value.map(norm) : c.value === undefined ? [] : [norm(c.value)];
  const actualList = Array.isArray(actual) ? actual.map(norm) : null;
  switch (c.op) {
    case 'is_set':
      return actualList ? actualList.length > 0 : actual !== null && actual !== '' && actual !== false;
    case 'is_not_set':
      return actualList ? actualList.length === 0 : actual === null || actual === '' || actual === false;
    case 'is':
      if (typeof actual === 'boolean') return actual === (c.value === true || norm(c.value) === 'true');
      if (actualList) return actualList.includes(list[0] ?? '');
      return norm(actual) === (list[0] ?? '') && actual !== null;
    case 'is_not':
      return !checkCondition({ ...c, op: 'is' }, facts);
    case 'in':
      return actualList ? actualList.some((a) => list.includes(a)) : actual !== null && list.includes(norm(actual));
    case 'not_in':
      return !checkCondition({ ...c, op: 'in' }, facts);
    case 'gte':
    case 'lte': {
      if (typeof actual !== 'number') return false;
      const n = Number(c.value);
      if (!Number.isFinite(n)) return false;
      return c.op === 'gte' ? actual >= n : actual <= n;
    }
    case 'contains':
      return actualList ? actualList.some((a) => a.includes(list[0] ?? '')) : actual !== null && norm(actual).includes(list[0] ?? '');
    default:
      return false;
  }
}

export function checkConditions(group: ConditionGroup, facts: AutomationFacts): boolean {
  if (!group.conditions.length) return true;
  return group.match === 'any' ? group.conditions.some((c) => checkCondition(c, facts)) : group.conditions.every((c) => checkCondition(c, facts));
}

// ── Actions ─────────────────────────────────────────────────────────────────

const tagSchema = z.string().trim().toLowerCase().min(1).max(40).regex(/^[\p{L}\p{N} _-]+$/u, 'Letters, digits, spaces, _ and -');

export const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('send_template'), channel: z.enum(['email', 'whatsapp']), templateId: uuidSchema }),
  z.object({ type: z.literal('assign'), userId: uuidSchema.nullable().optional(), groupId: uuidSchema.nullable().optional() }),
  z.object({ type: z.literal('tag'), add: z.array(tagSchema).max(10).default([]), remove: z.array(tagSchema).max(10).default([]) }),
  z.object({ type: z.literal('pause_campaign'), campaignId: uuidSchema.nullable().optional() }),
  z.object({
    type: z.literal('notify'),
    userId: uuidSchema.nullable().optional(),
    permission: z.string().max(60).nullable().optional(),
    title: z.string().trim().min(2).max(140),
    body: z.string().trim().max(500).optional(),
    email: z.boolean().default(false),
  }),
  z.object({ type: z.literal('set_handler'), handler: z.enum(['cro', 'staff']) }),
]);
export type AutomationAction = z.infer<typeof actionSchema>;
export type AutomationActionType = AutomationAction['type'];
export const ACTION_LABELS: Record<AutomationActionType, string> = {
  send_template: 'Send a template',
  assign: 'Assign',
  tag: 'Tag the lead',
  pause_campaign: 'Pause a campaign',
  notify: 'Notify',
  set_handler: 'Hand the conversation to',
};

// ── Rules ───────────────────────────────────────────────────────────────────

export const automationRuleSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).nullable().optional(),
  trigger: triggerSchema,
  conditions: conditionGroupSchema,
  actions: z.array(actionSchema).min(1).max(5),
  dryRun: z.boolean().default(false),
});
export type AutomationRuleInput = z.infer<typeof automationRuleSchema>;
export const automationRuleUpdateSchema = automationRuleSchema.partial();

export interface AutomationRuleItem {
  id: string;
  name: string;
  description: string | null;
  trigger: AutomationTrigger;
  conditions: ConditionGroup;
  actions: AutomationAction[];
  active: boolean;
  dryRun: boolean;
  summary: string;
  createdBy: { id: string; name: string } | null;
  lastRunAt: string | null;
  runs7d: { done: number; skipped: number; failed: number; dead: number };
  lastError: string | null;
  createdAt: string;
}

export const AUTOMATION_RUN_STATUSES = ['queued', 'running', 'done', 'skipped', 'failed', 'dead', 'dry_run', 'dismissed'] as const;
export type AutomationRunStatusValue = (typeof AUTOMATION_RUN_STATUSES)[number];

export const automationRunQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  ruleId: uuidSchema.optional(),
  status: z.enum(AUTOMATION_RUN_STATUSES).optional(),
  companyId: uuidSchema.optional(),
});

export interface AutomationRunItem {
  id: string;
  rule: { id: string; name: string };
  status: AutomationRunStatusValue;
  skipReason: string | null;
  error: string | null;
  attempts: number;
  company: { id: string; name: string } | null;
  conversationId: string | null;
  log: { action: string; result: string; at: string }[];
  createdAt: string;
  finishedAt: string | null;
}

export interface AutomationPreview {
  /** How many entities match right now (for event rules: among the latest leads looked at). */
  matching: number;
  checked: number;
  examples: { companyId: string; name: string; reason?: string }[];
  note: string;
}

export const appSettingsSchema = z.object({
  timeZone: z.string().trim().min(3).max(60),
  automationPaused: z.boolean(),
});
export type AppSettingsItem = z.infer<typeof appSettingsSchema>;

/** Plain-English summary of a rule, for lists and the builder. */
export function describeRule(r: { trigger: AutomationTrigger; conditions: ConditionGroup; actions: AutomationAction[] }): string {
  const when =
    r.trigger.type === 'time'
      ? `On schedule "${r.trigger.cron}"`
      : r.trigger.event === 'lead.no_response'
        ? `When a lead hasn't replied for ${r.trigger.days ?? 3} days${r.trigger.channel ? ` on ${r.trigger.channel === 'email' ? 'email' : 'WhatsApp'}` : ''}`
        : `When ${EVENT_LABELS[r.trigger.event].charAt(0).toLowerCase()}${EVENT_LABELS[r.trigger.event].slice(1)}`;
  const conds = r.conditions.conditions.map((c) => `${CONDITION_FIELDS[c.field].label.toLowerCase()} ${OP_LABELS[c.op]}${c.value === undefined ? '' : ` ${Array.isArray(c.value) ? c.value.join(', ') : String(c.value)}`}`);
  const ifPart = conds.length ? `, and ${conds.join(r.conditions.match === 'any' ? ' or ' : ' and ')}` : '';
  const acts = r.actions.map((a) => {
    switch (a.type) {
      case 'send_template':
        return `send a ${a.channel === 'email' ? 'email' : 'WhatsApp'} template`;
      case 'assign':
        return a.groupId ? 'assign in turn within a group' : 'assign to a user';
      case 'tag':
        return [a.add.length ? `tag ${a.add.join(', ')}` : '', a.remove.length ? `remove tag ${a.remove.join(', ')}` : ''].filter(Boolean).join(' and ');
      case 'pause_campaign':
        return 'pause the campaign';
      case 'notify':
        return 'notify staff';
      case 'set_handler':
        return a.handler === 'cro' ? 'hand the conversation to the CRO agent' : 'hand the conversation to staff';
    }
  });
  return `${when}${ifPart}: ${acts.join(', then ')}.`;
}

// ── Analytics ───────────────────────────────────────────────────────────────

export const analyticsQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  industryId: uuidSchema.optional(),
  channel: z.enum(['email', 'whatsapp']).optional(),
  campaignId: uuidSchema.optional(),
});
export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;

export interface Rate {
  count: number;
  of: number;
  /** 0–1, or null when there is nothing to divide by */
  rate: number | null;
}

export interface AnalyticsOverview {
  range: { from: string; to: string; timeZone: string };
  extraction: { jobs: number; succeeded: number; failed: number; successRate: number | null; found: number; created: number; merged: number; reviewQueue: number; blockedSources: number };
  email: { sent: number; delivered: Rate; opened: Rate; clicked: Rate; replied: Rate; bounced: Rate; complained: Rate; unsubscribed: Rate };
  whatsapp: { sent: number; delivered: Rate; read: Rate; replied: Rate; failed: Rate; optedOut: number; qualityRating: string | null };
  cro: { conversations: number; aiReplies: number; escalations: number; escalationReasons: { reason: string; count: number }[]; handovers: number; qualificationRate: Rate; averageScore: number | null; costUsd: number };
  funnel: { step: string; count: number }[];
  automation: { runs: number; done: number; skipped: number; failed: number; dead: number; skipReasons: { reason: string; count: number }[] };
  campaigns: { id: string; name: string; channel: string; sent: number; delivered: number; opened: number; clicked: number; replied: number; bounced: number }[];
  generatedAt: string;
}

export const SERIES_METRICS = ['leads_created', 'email_sent', 'email_opened', 'email_replied', 'wa_sent', 'wa_replied', 'qualified'] as const;
export type SeriesMetric = (typeof SERIES_METRICS)[number];
export const SERIES_LABELS: Record<SeriesMetric, string> = {
  leads_created: 'New leads',
  email_sent: 'Emails sent',
  email_opened: 'Emails opened',
  email_replied: 'Email replies',
  wa_sent: 'WhatsApp sent',
  wa_replied: 'WhatsApp replies',
  qualified: 'Qualified',
};
export interface AnalyticsSeries {
  days: string[];
  series: Record<SeriesMetric, number[]>;
}
