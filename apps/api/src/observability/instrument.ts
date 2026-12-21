/**
 * Tracing and error reporting (P6). Imported first by main.ts and worker.ts, before Nest and
 * the instrumented libraries load. Both stay off unless configured:
 *  - traces go to OTEL_EXPORTER_OTLP_ENDPOINT (an ADOT collector next to each task on AWS);
 *  - errors go to SENTRY_DSN, without request bodies, headers, cookies, query strings or
 *    user details (lead PII never leaves AWS this way).
 * Reads process.env directly: this runs before the env schema loads.
 */
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { PrismaInstrumentation } from '@prisma/instrumentation';
import * as Sentry from '@sentry/nestjs';

export function startInstrumentation(service: 'leadpilot-api' | 'leadpilot-worker'): void {
  const env = process.env;
  if (env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    const sdk = new NodeSDK({
      resource: resourceFromAttributes({
        [ATTR_SERVICE_NAME]: env.OTEL_SERVICE_NAME || service,
        [ATTR_SERVICE_VERSION]: env.APP_VERSION || 'dev',
        'deployment.environment.name': env.DEPLOY_ENV || 'dev',
      }),
      traceExporter: new OTLPTraceExporter(),
      instrumentations: [
        // Health checks and metrics scrapes would drown the real traffic.
        new HttpInstrumentation({ ignoreIncomingRequestHook: (req) => /\/(health|metrics)/.test(req.url ?? '') }),
        new ExpressInstrumentation(),
        new IORedisInstrumentation(),
        new PrismaInstrumentation(),
      ],
    });
    sdk.start();
    process.once('SIGTERM', () => void sdk.shutdown().catch(() => undefined));
  }

  if (env.SENTRY_DSN) {
    Sentry.init({
      dsn: env.SENTRY_DSN,
      environment: env.DEPLOY_ENV || 'dev',
      release: env.APP_VERSION,
      // Errors only: traces go through OpenTelemetry above.
      tracesSampleRate: 0,
      dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
      beforeSend: scrubEvent,
    });
  }
}

/** Belt and braces: drop anything request- or user-shaped that an integration still attached. */
export function scrubEvent<T extends { request?: unknown; user?: unknown; extra?: unknown }>(event: T): T {
  delete event.request;
  delete event.user;
  delete event.extra;
  return event;
}
