// Server-side error reporting for the console; off unless SENTRY_DSN is set.
import * as Sentry from '@sentry/nextjs';
import { sentryOptions } from '@/lib/sentry-options';

export function register(): void {
  if (process.env.SENTRY_DSN) Sentry.init({ dsn: process.env.SENTRY_DSN, ...sentryOptions });
}

export const onRequestError = Sentry.captureRequestError;
