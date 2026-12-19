import { z } from 'zod';
import { paginationQuerySchema, uuidSchema } from './schemas';

// ── Enums ────────────────────────────────────────────────────────────────────

export const COMPANY_STATUSES = ['new', 'review', 'active', 'contacted', 'qualified', 'customer', 'do_not_contact'] as const;
export type CompanyStatusValue = (typeof COMPANY_STATUSES)[number];
/** Statuses an admin may set by hand; later ones are set by campaigns and the CRO agent. */
export const EDITABLE_COMPANY_STATUSES = ['new', 'review', 'active', 'do_not_contact'] as const;

export const CATEGORY_METHODS = ['rule', 'llm', 'manual', 'import'] as const;
export type CategoryMethod = (typeof CATEGORY_METHODS)[number];

export const LAWFUL_BASES = ['legitimate_interest', 'consent', 'contract'] as const;

export const CONNECTORS = ['places_discovery', 'directory_crawler', 'provider_api', 'manual'] as const;
export type ConnectorKind = (typeof CONNECTORS)[number];

export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export type JobStatusValue = (typeof JOB_STATUSES)[number];

/** Below this the keyword rule asks the LLM; below REVIEW the lead waits for an admin. */
export const CATEGORY_LLM_THRESHOLD = 0.7;
export const CATEGORY_REVIEW_THRESHOLD = 0.5;

const countrySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/, 'Use a two-letter country code, e.g. PK');
const e164Schema = z.string().regex(/^\+[1-9]\d{6,14}$/, 'Phone numbers must be in E.164 form, e.g. +922134567890');
const cronSchema = z
  .string()
  .trim()
  .regex(/^(\S+\s+){4}\S+$/, 'Use a 5-field cron expression, e.g. 0 3 * * 1');

// ── Ingest (extractor → API, internal) ───────────────────────────────────────

export const ingestListingSchema = z.object({
  name: z.string().trim().min(1).max(300),
  website: z.url().max(2048).optional(),
  emails: z.array(z.string().trim().toLowerCase().max(254)).max(10).default([]),
  phones: z.array(e164Schema).max(10).default([]),
  city: z.string().trim().max(120).optional(),
  country: countrySchema.optional(),
  /** Google place ID: the only Places field the terms allow us to keep. */
  placeId: z.string().max(300).optional(),
  /** The page the stored values came from (the company's own site). */
  sourceUrl: z.url().max(2048),
  contentHash: z.string().max(128).optional(),
  industrySlug: z.string().max(60).nullable().optional(),
  industryConfidence: z.number().min(0).max(1).default(0),
  categoryMethod: z.enum(['rule', 'llm']).default('rule'),
  categoryReason: z.string().max(300).optional(),
});
export type IngestListing = z.infer<typeof ingestListingSchema>;

export const ingestBatchSchema = z.object({
  jobId: uuidSchema,
  listings: z.array(ingestListingSchema).max(200),
});
export type IngestBatch = z.infer<typeof ingestBatchSchema>;

export interface IngestResult {
  created: number;
  updated: number;
  unchanged: number;
  review: number;
  rejected: { index: number; reason: string }[];
}

export const jobProgressSchema = z.object({
  status: z.enum(JOB_STATUSES).optional(),
  stats: z.record(z.string(), z.unknown()).optional(),
  cursor: z.record(z.string(), z.unknown()).nullable().optional(),
  error: z.string().max(2000).nullable().optional(),
});
export type JobProgress = z.infer<typeof jobProgressSchema>;

export const sourceBlockedSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  url: z.string().max(2048).optional(),
});

export const knownPlacesSchema = z.object({
  placeIds: z.array(z.string().max(300)).max(500),
  /** Places refreshed more recently than this are skipped (incremental runs). */
  maxAgeDays: z.number().int().min(0).max(365).default(30),
});

// ── Industries ───────────────────────────────────────────────────────────────

export const industryInputSchema = z.object({
  name: z.string().trim().min(2).max(60),
  keywords: z
    .array(z.string().trim().toLowerCase().min(2).max(60))
    .max(100)
    .transform((k) => [...new Set(k)]),
  active: z.boolean().default(true),
});
export const updateIndustrySchema = industryInputSchema.partial();

export interface IndustryItem {
  id: string;
  name: string;
  slug: string;
  keywords: string[];
  active: boolean;
  leadCount: number;
}

// ── Sources and jobs ─────────────────────────────────────────────────────────

/** A generic polite crawler for a listing site the admin has permission to crawl. */
export const directoryConfigSchema = z.object({
  startUrls: z.array(z.url()).min(1).max(20),
  itemSelector: z.string().min(1).max(300),
  nameSelector: z.string().min(1).max(300),
  websiteSelector: z.string().max(300).optional(),
  phoneSelector: z.string().max(300).optional(),
  nextPageSelector: z.string().max(300).optional(),
  maxPages: z.number().int().min(1).max(50).default(5),
});

export const sourceInputSchema = z.object({
  name: z.string().trim().min(2).max(120),
  connector: z.enum(CONNECTORS),
  baseUrl: z.url().optional(),
  config: z.record(z.string(), z.unknown()).default({}),
  /** Cron in UTC; empty for manual runs only. */
  schedule: cronSchema.nullable().optional(),
  /** Default query for scheduled runs. */
  defaultQuery: z.lazy(() => jobQuerySchema).nullable().optional(),
});
export const updateSourceSchema = sourceInputSchema.partial().extend({ status: z.enum(['active', 'paused']).optional() });

export const jobQuerySchema = z.object({
  text: z.string().trim().min(2).max(200),
  city: z.string().trim().max(120).optional(),
  country: countrySchema.optional(),
  maxResults: z.number().int().min(1).max(60).default(20),
});
export type JobQuery = z.infer<typeof jobQuerySchema>;

export const createJobSchema = z.object({
  sourceId: uuidSchema,
  query: jobQuerySchema,
});

export interface SourceItem {
  id: string;
  name: string;
  type: 'provider_api' | 'crawler' | 'import' | 'inbound';
  connector: ConnectorKind;
  baseUrl: string | null;
  status: 'active' | 'paused' | 'blocked';
  blockedReason: string | null;
  blockedAt: string | null;
  schedule: string | null;
  defaultQuery: JobQuery | null;
  config: Record<string, unknown>;
  lastRunAt: string | null;
  leadCount: number;
}

export interface JobStats {
  discovered?: number;
  skippedKnown?: number;
  noWebsite?: number;
  crawled?: number;
  robotsDisallowed?: number;
  captcha?: number;
  failed?: number;
  created?: number;
  updated?: number;
  unchanged?: number;
  review?: number;
  rejected?: number;
  llmCalls?: number;
}

export interface JobItem {
  id: string;
  sourceId: string;
  sourceName: string;
  status: JobStatusValue;
  query: JobQuery;
  stats: JobStats;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdByName: string | null;
}

// ── Leads ────────────────────────────────────────────────────────────────────

export const listLeadsQuerySchema = paginationQuerySchema.extend({
  industryId: z.union([uuidSchema, z.literal('none')]).optional(),
  sourceId: uuidSchema.optional(),
  status: z.enum(COMPANY_STATUSES).optional(),
  country: countrySchema.optional(),
  city: z.string().trim().max(120).optional(),
  maxConfidence: z.coerce.number().min(0).max(1).optional(),
  sort: z.enum(['collectedAt', 'name', 'confidence']).default('collectedAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
});
export type ListLeadsQuery = z.infer<typeof listLeadsQuerySchema>;

export const exportLeadsQuerySchema = listLeadsQuerySchema.omit({ page: true, pageSize: true });

export const updateLeadSchema = z
  .object({
    name: z.string().trim().min(1).max(300),
    website: z.url().max(2048).nullable(),
    email: z.string().trim().toLowerCase().max(254).pipe(z.email()).nullable(),
    phone: z.string().trim().max(40).nullable(),
    city: z.string().trim().max(120).nullable(),
    country: countrySchema.nullable(),
    status: z.enum(EDITABLE_COMPANY_STATUSES),
    lawfulBasis: z.enum(LAWFUL_BASES),
  })
  .partial();
export type UpdateLeadInput = z.infer<typeof updateLeadSchema>;

export const recategoriseSchema = z.object({ industryId: uuidSchema.nullable() });

export const bulkLeadsSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('set_industry'), ids: z.array(uuidSchema).min(1).max(500), industryId: uuidSchema.nullable() }),
  z.object({ action: z.literal('set_status'), ids: z.array(uuidSchema).min(1).max(500), status: z.enum(EDITABLE_COMPANY_STATUSES) }),
  z.object({ action: z.literal('delete'), ids: z.array(uuidSchema).min(1).max(500) }),
]);
export type BulkLeadsInput = z.infer<typeof bulkLeadsSchema>;

export const importLeadsSchema = z.object({
  /** CSV text with a header row; see the import help for column names. */
  csv: z.string().min(1).max(2_000_000),
  defaultCountry: countrySchema.optional(),
  lawfulBasis: z.enum(LAWFUL_BASES).default('legitimate_interest'),
  /** Where the rows came from, kept on every lead (GDPR record of source). */
  sourceDescription: z.string().trim().min(3).max(200),
});

export const IMPORT_COLUMNS = ['name', 'website', 'email', 'phone', 'city', 'country', 'industry'] as const;

export interface ImportResult {
  created: number;
  updated: number;
  rejected: { row: number; reason: string }[];
}

export interface LeadListItem {
  id: string;
  name: string;
  website: string | null;
  domain: string | null;
  email: string | null;
  phone: string | null;
  city: string | null;
  country: string | null;
  industry: { id: string; name: string } | null;
  industryConfidence: number | null;
  categoryMethod: CategoryMethod | null;
  status: CompanyStatusValue;
  source: { id: string; name: string } | null;
  collectedAt: string;
}

export interface LeadDetail extends LeadListItem {
  placeId: string | null;
  sourceUrl: string | null;
  sourceType: string | null;
  lawfulBasis: string;
  categoryReason: string | null;
  reviewReason: string | null;
  editedFields: string[];
  lastSeenAt: string | null;
  retentionUntil: string | null;
  contacts: LeadContact[];
}

export interface LeadContact {
  id: string;
  name: string | null;
  role: string | null;
  email: string | null;
  phone: string | null;
  /** "General enquiries": made from the company's published email/phone for a campaign */
  isGeneral: boolean;
  optInStatus: 'unknown' | 'opted_in' | 'opted_out';
  optInSource: string | null;
  waOptInStatus: 'unknown' | 'opted_in' | 'opted_out';
  waOptInSource: string | null;
}

// ── Privacy (data-subject requests) ──────────────────────────────────────────

export const privacyRequestSchema = z
  .object({
    email: z.string().trim().toLowerCase().max(254).pipe(z.email()).optional(),
    phone: z.string().trim().max(40).optional(),
    /** Default country for parsing a phone number without a + prefix. */
    country: countrySchema.optional(),
  })
  .refine((v) => v.email || v.phone, { message: 'Give an email address or a phone number' });
export type PrivacyRequest = z.infer<typeof privacyRequestSchema>;

// ── Notifications ────────────────────────────────────────────────────────────

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}
