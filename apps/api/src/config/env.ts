import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const base64Key = (bytes: number) =>
  z
    .string()
    .min(1)
    .refine((v) => Buffer.from(v, 'base64').length === bytes, `must be ${bytes} bytes, base64-encoded`);

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_NAME: z.string().default('LeadPilot'),
  DRY_RUN: bool.default(true),
  API_PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:3000')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  COOKIE_SECURE: bool.default(true),
  COOKIE_DOMAIN: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_CHALLENGE_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(7),
  REFRESH_TOKEN_ABSOLUTE_DAYS: z.coerce.number().int().min(1).default(30),
  DATA_ENCRYPTION_KEY: base64Key(32),
  BLIND_INDEX_KEY: base64Key(32),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  LOG_PRETTY: bool.default(false),
  /** Per-IP attempts per minute on credential endpoints. Raise only for automated test runs. */
  AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(5),
  // Requests per minute per IP for everything else (webhooks and tracking links are exempt).
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(300),
  /** Shared secret for service-to-service calls (API ↔ extractor ↔ agents). */
  INTERNAL_SERVICE_TOKEN: z.string().min(32),
  EXTRACTOR_URL: z.url().default('http://localhost:8001'),
  /** Runs scheduled sources and the retention sweep. Off in tests. */
  SCHEDULER_ENABLED: bool.default(true),

  // ── Phase 3: sending ──────────────────────────────────────────────────────
  /** Where recipients reach tracking links and the unsubscribe page (the web origin). */
  PUBLIC_BASE_URL: z.url().default('http://localhost:3000'),
  /** Signs click-tracking redirects. */
  TRACKING_SECRET: z.string().min(32),
  /** Runs the send queues, the campaign dispatcher and event retries in this process. */
  RUN_WORKERS: bool.default(true),
  /**
   * How a stored webhook event is applied: in the request ('inline', simple, used by tests and
   * single-process dev) or by the worker ('queue', for deployments: the webhook answers once the
   * event is stored, P6).
   */
  WEBHOOK_APPLY: z.enum(['inline', 'queue']).default('inline'),
  AGENTS_URL: z.url().default('http://localhost:8002'),
  EMAIL_PROVIDER: z.enum(['smtp', 'ses', 'mock']).default('smtp'),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  SMTP_SECURE: bool.default(false),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  /** SES: credentials come from the AWS default chain (IAM role in production). */
  AWS_REGION: z.string().default('us-east-1'),
  SES_CONFIGURATION_SET: z.string().optional(),
  /** SNS topics allowed to send events to /webhooks/ses (comma-separated ARNs). */
  SES_SNS_TOPIC_ARNS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  WHATSAPP_PROVIDER: z.enum(['meta', 'mock']).default('mock'),
  META_GRAPH_VERSION: z.string().default('v23.0'),
  META_ACCESS_TOKEN: z.string().optional(),
  META_WABA_ID: z.string().optional(),
  /** Signs Meta webhooks (X-Hub-Signature-256). Also signs the dev simulator's payloads. */
  META_APP_SECRET: z.string().min(16).default('dev-meta-app-secret-change-me'),
  META_VERIFY_TOKEN: z.string().min(8).default('dev-verify-token'),

  // ── Phase 6: monitoring ───────────────────────────────────────────────────
  /** Serves Prometheus metrics on this port (inside the network only, never via the load balancer). 0 = off. */
  METRICS_PORT: z.coerce.number().int().min(0).max(65535).default(0),
  /** Sentry error reporting; empty = off. Request bodies, headers, cookies and user details are never sent. */
  SENTRY_DSN: z.string().default(''),
  /** dev | staging | production: tags errors and traces. */
  DEPLOY_ENV: z.string().default('dev'),
  /** Tracing turns on when OTEL_EXPORTER_OTLP_ENDPOINT is set (read by the OpenTelemetry SDK). */
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().default(''),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

/**
 * Loads the repo-root `.env` (if any) once, then validates process.env. Tests skip the file:
 * they're configured by test/setup-env.ts and CI alone, so a developer's `.env` (workers on,
 * scheduler on, a live extractor) can't change how they behave. loadEnvFile also writes to
 * the real process environment, which Jest would hand on to the next test file.
 */
export function getEnv(): Env {
  if (cached) return cached;
  const candidates = process.env.NODE_ENV === 'test' ? [] : [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      // Never overrides variables that are already set (docker / CI / Secrets Manager win).
      process.loadEnvFile(candidate);
      break;
    }
  }
  composeDatabaseUrl(process.env);
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  if (parsed.data.NODE_ENV === 'production' && !parsed.data.COOKIE_SECURE) {
    throw new Error('COOKIE_SECURE must be true in production');
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.WHATSAPP_PROVIDER === 'meta') {
    // The defaults are for local development only: anyone could forge webhooks with them.
    if (parsed.data.META_APP_SECRET.startsWith('dev-') || parsed.data.META_VERIFY_TOKEN.startsWith('dev-')) {
      throw new Error('Set META_APP_SECRET and META_VERIFY_TOKEN in production');
    }
  }
  cached = parsed.data;
  return cached;
}

/**
 * On AWS the database password is managed by RDS in Secrets Manager (it never passes through
 * Terraform), and ECS injects its parts: DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD.
 * This builds DATABASE_URL from them when it isn't set. TLS to RDS is required.
 */
export function composeDatabaseUrl(e: NodeJS.ProcessEnv): void {
  if (e.DATABASE_URL || !e.DB_HOST || !e.DB_PASSWORD) return;
  const user = encodeURIComponent(e.DB_USER ?? 'leadpilot');
  const pass = encodeURIComponent(e.DB_PASSWORD);
  e.DATABASE_URL = `postgresql://${user}:${pass}@${e.DB_HOST}:${e.DB_PORT ?? '5432'}/${e.DB_NAME ?? 'leadpilot'}?schema=public&sslmode=require`;
}

/** Test helper. */
export function resetEnvCache(): void {
  cached = undefined;
}
