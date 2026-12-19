// Defaults so modules that read the environment can load in unit tests.
// Real values (CI service containers, local .env) take precedence.
const defaults: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://leadpilot:leadpilot_dev@localhost:5432/leadpilot_test?schema=public',
  REDIS_URL: 'redis://localhost:6379/1',
  JWT_ACCESS_SECRET: 'test-access-secret-test-access-secret-0123456789',
  JWT_CHALLENGE_SECRET: 'test-challenge-secret-test-challenge-secret-0123',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  BLIND_INDEX_KEY: Buffer.alloc(32, 9).toString('base64'),
  COOKIE_SECURE: 'false',
  INTERNAL_SERVICE_TOKEN: 'test-internal-service-token-0123456789abcdef',
  SCHEDULER_ENABLED: 'false',
  TRACKING_SECRET: 'test-tracking-secret-0123456789abcdef0123',
  EMAIL_PROVIDER: 'mock',
  WHATSAPP_PROVIDER: 'mock',
  RUN_WORKERS: 'false',
  AGENTS_URL: 'http://127.0.0.1:9',
  LOG_LEVEL: 'warn',
  LOG_PRETTY: 'false',
  SEED_ADMIN_EMAIL: 'admin@leadpilot.local',
  SEED_ADMIN_PASSWORD: 'ChangeMe!Admin2026',
  SEED_DEMO_PASSWORD: 'ChangeMe!Demo2026',
};
for (const [k, v] of Object.entries(defaults)) process.env[k] ??= v;
