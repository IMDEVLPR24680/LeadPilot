import { z } from 'zod';
import type { SendChannel } from './messaging';
import { paginationQuerySchema, uuidSchema } from './schemas';

// ── Agent output (Appendix A of the brief, plus `need` and `explicit_interest`) ──

export const INTEREST_LEVELS = ['none', 'low', 'medium', 'high'] as const;
export const INDUSTRY_FITS = ['poor', 'fair', 'good'] as const;
export const NEED_LEVELS = ['none', 'vague', 'clear'] as const;
export const BUDGET_SIGNALS = ['unknown', 'low', 'medium', 'high'] as const;
export const TIMELINE_SIGNALS = ['unknown', 'now', '1-3 months', 'later'] as const;
export const DECISION_MAKER = ['unknown', 'yes', 'no'] as const;
export const CRO_ACTIONS = ['continue', 'escalate', 'handover', 'close', 'opt_out'] as const;
export type CroAction = (typeof CRO_ACTIONS)[number];

export const croQualificationSchema = z.object({
  score: z.number().int().min(0).max(100),
  interest_level: z.enum(INTEREST_LEVELS),
  industry_fit: z.enum(INDUSTRY_FITS),
  intent: z.string().max(200),
  need: z.enum(NEED_LEVELS),
  budget_signal: z.enum(BUDGET_SIGNALS),
  timeline_signal: z.enum(TIMELINE_SIGNALS),
  decision_maker: z.enum(DECISION_MAKER),
  explicit_interest: z.boolean(),
  rationale: z.string().max(400),
});
export type CroQualification = z.infer<typeof croQualificationSchema>;

export const croOutputSchema = z.object({
  reply_text: z.string().max(4000),
  qualification: croQualificationSchema,
  action: z.enum(CRO_ACTIONS),
  handover_summary: z.string().max(1500),
});
export type CroOutput = z.infer<typeof croOutputSchema>;

/** What the agents service returns: the output plus usage. */
export interface CroResponse {
  output: CroOutput;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
}

// ── Playbook scoring (computed in code; the model only judges each signal) ────

export const WEIGHT_KEYS = ['interest', 'industry_fit', 'intent', 'timeline', 'budget', 'decision_maker'] as const;
export type WeightKey = (typeof WEIGHT_KEYS)[number];
export type PlaybookWeights = Record<WeightKey, number>;
export const DEFAULT_WEIGHTS: PlaybookWeights = { interest: 30, industry_fit: 20, intent: 20, timeline: 10, budget: 10, decision_maker: 10 };

export const SIGNAL_VALUES = {
  interest: { none: 0, low: 0.3, medium: 0.6, high: 1 },
  industry_fit: { poor: 0, fair: 0.5, good: 1 },
  intent: { none: 0, vague: 0.5, clear: 1 },
  timeline: { unknown: 0, later: 0.3, '1-3 months': 0.7, now: 1 },
  budget: { unknown: 0, low: 0.3, medium: 0.7, high: 1 },
  decision_maker: { unknown: 0, no: 0.3, yes: 1 },
} as const satisfies Record<WeightKey, Record<string, number>>;

export type ScoreBreakdown = Record<WeightKey, { signal: string; points: number; max: number }>;

export function signalsOf(q: CroQualification): Record<WeightKey, string> {
  return {
    interest: q.interest_level,
    industry_fit: q.industry_fit,
    intent: q.need,
    timeline: q.timeline_signal,
    budget: q.budget_signal,
    decision_maker: q.decision_maker,
  };
}

export function scoreBreakdown(signals: Record<WeightKey, string>, weights: PlaybookWeights): ScoreBreakdown {
  const out = {} as ScoreBreakdown;
  for (const k of WEIGHT_KEYS) {
    const value = (SIGNAL_VALUES[k] as Record<string, number>)[signals[k]] ?? 0;
    out[k] = { signal: signals[k], points: Math.round(weights[k] * value * 10) / 10, max: weights[k] };
  }
  return out;
}

export function playbookScore(signals: Record<WeightKey, string>, weights: PlaybookWeights): number {
  const b = scoreBreakdown(signals, weights);
  return Math.max(0, Math.min(100, Math.round(WEIGHT_KEYS.reduce((sum, k) => sum + b[k].points, 0))));
}

export const weightsSchema = z
  .object(Object.fromEntries(WEIGHT_KEYS.map((k) => [k, z.number().int().min(0).max(100)])) as Record<WeightKey, z.ZodNumber>)
  .refine((w) => WEIGHT_KEYS.reduce((s, k) => s + w[k], 0) === 100, { message: 'Weights must add up to 100' });

// ── Settings and knowledge base ─────────────────────────────────────────────

export const CRO_MODES = ['off', 'review', 'autopilot'] as const;
export type CroMode = (typeof CRO_MODES)[number];
export const KNOWLEDGE_TYPES = ['service', 'faq', 'price_range', 'link'] as const;
export type KnowledgeType = (typeof KNOWLEDGE_TYPES)[number];

export const croSettingsSchema = z.object({
  agentName: z.string().trim().min(1).max(60),
  serviceSummary: z.string().trim().min(3).max(500),
  emailMode: z.enum(CRO_MODES),
  whatsappMode: z.enum(CRO_MODES),
  replyDelaySeconds: z.number().int().min(0).max(3600),
  dailyBudgetUsd: z.number().min(0).max(10000),
  handoverThreshold: z.number().int().min(1).max(100),
  weights: weightsSchema,
  escalationWords: z.array(z.string().trim().min(2).max(60)).max(200),
  maxAiTurns: z.number().int().min(1).max(100),
});
export type CroSettingsInput = z.infer<typeof croSettingsSchema>;
export interface CroSettingsItem extends CroSettingsInput {
  llmProvider: string;
  model: string;
  spentTodayUsd: number;
  approvedKnowledge: number;
}

export const knowledgeItemSchema = z.object({
  type: z.enum(KNOWLEDGE_TYPES),
  title: z.string().trim().min(2).max(120),
  body: z.string().trim().min(2).max(4000),
  industryId: uuidSchema.nullable().optional(),
  active: z.boolean().optional(),
});
export const knowledgeUpdateSchema = knowledgeItemSchema.partial();
export type KnowledgeItemInput = z.infer<typeof knowledgeItemSchema>;
export interface KnowledgeItemDto {
  id: string;
  type: KnowledgeType;
  title: string;
  body: string;
  industry: { id: string; name: string } | null;
  approved: boolean;
  approvedBy: { id: string; name: string } | null;
  approvedAt: string | null;
  active: boolean;
  updatedAt: string;
}

/** Test conversation in the console: nothing is stored or sent. */
export const croTestSchema = z.object({
  channel: z.enum(['email', 'whatsapp']),
  industryId: uuidSchema.nullable().optional(),
  messages: z
    .array(z.object({ direction: z.enum(['inbound', 'outbound']), body: z.string().trim().min(1).max(4000) }))
    .min(1)
    .max(30),
});
export interface CroTurnResult {
  reply: string | null;
  action: CroAction;
  score: number;
  breakdown: ScoreBreakdown;
  qualification: CroQualification | null;
  handoverSummary: string;
  /** Set when a guardrail changed what the model wanted. */
  guardrail: string | null;
  model: string;
  costUsd: number;
}

// ── Conversations: AI state ──────────────────────────────────────────────────

export interface AiDraft {
  reply: string | null;
  action: CroAction;
  score: number;
  guardrail: string | null;
  qualificationId: string;
  createdAt: string;
}

export interface QualificationItem {
  id: string;
  score: number;
  modelScore: number | null;
  breakdown: ScoreBreakdown;
  intent: string;
  explicitInterest: boolean;
  rationale: string;
  action: string | null;
  model: string | null;
  costUsd: number | null;
  qualifiedAt: string;
}

export const draftSendSchema = z.object({ text: z.string().trim().min(1).max(4096).optional() });

// ── CRM ──────────────────────────────────────────────────────────────────────

export const CRM_STAGES = ['new', 'contacted', 'meeting', 'proposal', 'won', 'lost'] as const;
export type CrmStageValue = (typeof CRM_STAGES)[number];

export const crmListQuerySchema = paginationQuerySchema.extend({
  stage: z.enum(CRM_STAGES).optional(),
  industryId: uuidSchema.optional(),
  assignedToId: z.union([uuidSchema, z.literal('none'), z.literal('me')]).optional(),
  minScore: z.coerce.number().int().min(0).max(100).optional(),
});
export const crmUpdateSchema = z.object({ stage: z.enum(CRM_STAGES) });
export const crmNoteSchema = z.object({ body: z.string().trim().min(1).max(4000) });
export const crmAssignSchema = z.object({ userId: uuidSchema.nullable() });
export const crmConnectorSchema = z.object({ kind: z.enum(['none', 'mock']), config: z.record(z.string(), z.string()).optional() });

export interface CrmLeadItem {
  id: string;
  stage: CrmStageValue;
  score: number | null;
  company: { id: string; name: string; industry: string | null; city: string | null; country: string | null };
  contact: { id: string; name: string | null };
  channel: SendChannel | null;
  assignedTo: { id: string; name: string } | null;
  externalCrmId: string | null;
  pushStatus: string | null;
  createdAt: string;
}

export interface CrmLeadDetail extends CrmLeadItem {
  handoverSummary: string | null;
  conversationId: string | null;
  qualification: QualificationItem | null;
  contactDetails: { email: string | null; phone: string | null; role: string | null };
  notes: { id: string; body: string; author: { id: string; name: string }; createdAt: string }[];
  pushError: string | null;
  assignedAt: string | null;
}

/**
 * Words that send a conversation to a person without asking the AI (legal topics,
 * complaints, anger). Matched as whole words or phrases, case-insensitively. Editable.
 */
export const DEFAULT_ESCALATION_WORDS = [
  // English
  'lawyer',
  'legal action',
  'legal',
  'solicitor',
  'court',
  'sue',
  'lawsuit',
  'contract',
  'complaint',
  'complain',
  'refund',
  'fraud',
  'scam',
  'harassment',
  'report you',
  'gdpr',
  'data protection',
  // Urdu
  'وکیل',
  'عدالت',
  'شکایت',
  'معاہدہ',
  'دھوکہ',
  // Roman Urdu
  'wakeel',
  'adalat',
  'shikayat',
  'muahida',
  'dhoka',
] as const;

/** Placeholder knowledge base: approved so the demo works; replace before any live run. */
export const PLACEHOLDER_KNOWLEDGE: { type: KnowledgeType; title: string; body: string }[] = [
  {
    type: 'service',
    title: 'What we do (placeholder)',
    body: '(placeholder) We help businesses find and follow up with new customers. Replace this with a short, true description of your services.',
  },
  {
    type: 'faq',
    title: 'How do we start? (placeholder)',
    body: '(placeholder) We start with a free 15-minute call to understand what you need. A team member then sends a written proposal.',
  },
  {
    type: 'faq',
    title: 'Where do we work? (placeholder)',
    body: '(placeholder) We work with businesses remotely and can meet in person in Karachi.',
  },
  {
    type: 'link',
    title: 'Website (placeholder)',
    body: 'https://leadpilot.example',
  },
];
