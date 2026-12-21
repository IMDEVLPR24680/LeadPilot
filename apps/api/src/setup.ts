import { RequestMethod, type INestApplication } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { API_PREFIX, COOKIES } from '@leadpilot/shared';
import { getEnv } from './config/env';
import { RequestContextMiddleware } from './common/context/request-context.middleware';
import type { Request, Response } from 'express';
import { httpDuration } from './observability/metrics';

// BigInt (audit log ids) is not JSON-serialisable by default.
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function (this: bigint) {
  return this.toString();
};

/** Shared by main.ts, the e2e tests and the OpenAPI export so they all behave the same. */
export function configureApp(app: NestExpressApplication): void {
  const env = getEnv();
  app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');
  // First middleware: everything after it (logging, guards, Prisma audit) sees the request context.
  const requestContext = new RequestContextMiddleware();
  app.use(requestContext.use.bind(requestContext));
  // Request timings for Prometheus, labelled by route pattern (never the raw URL, which holds ids).
  app.use((req: Request, res: Response, next: () => void) => {
    const end = httpDuration.startTimer();
    res.on('finish', () => {
      const route = (req as Request & { route?: { path?: string } }).route?.path;
      end({ method: req.method, route: route ? `${req.baseUrl}${route}` : 'unmatched', status: String(res.statusCode) });
    });
    next();
  });
  // /internal/* (service-to-service) stays outside the public prefix, so the web
  // proxy and the public load balancer, which only forward /api/v1/*, never reach it.
  app.setGlobalPrefix(API_PREFIX.replace(/^\//, ''), { exclude: [{ path: 'internal/{*rest}', method: RequestMethod.ALL }] });
  // Webhook signatures are checked over the exact bytes received (rawBody, enabled by the
  // caller). SNS posts JSON as text/plain.
  app.useBodyParser('text', { type: 'text/plain', limit: '256kb' });
  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({
    origin: (origin, cb) => cb(null, !origin || env.CORS_ORIGINS.includes(origin)),
    credentials: true,
    allowedHeaders: ['content-type', 'authorization', 'x-csrf-token', 'x-request-id'],
    exposedHeaders: ['x-request-id'],
    maxAge: 600,
  });
  app.enableShutdownHooks();
}

export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('LeadPilot API')
    .setDescription('Lead generation and outreach: auth and RBAC, leads and extraction, email and WhatsApp campaigns, the CRO agent and CRM, automation and analytics. Webhooks are signed by each provider.')
    .setVersion('1.0.0')
    .addBearerAuth()
    .addCookieAuth(COOKIES.access)
    .build();
  return SwaggerModule.createDocument(app, config);
}
