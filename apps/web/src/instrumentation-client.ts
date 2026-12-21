// Browser error reporting; off unless NEXT_PUBLIC_SENTRY_DSN is set at build time.
import * as Sentry from '@sentry/nextjs';
import { sentryOptions } from '@/lib/sentry-options';

if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
  Sentry.init({ dsn: process.env.NEXT_PUBLIC_SENTRY_DSN, ...sentryOptions });
}
