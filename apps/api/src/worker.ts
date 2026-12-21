import './observability/instrument-worker';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';

/**
 * The send worker and campaign dispatcher, with no HTTP server. In Docker the `api`
 * service runs with RUN_WORKERS=false and this process does the sending.
 */
async function bootstrap(): Promise<void> {
  process.env.RUN_WORKERS = 'true';
  // Imported after the override so the env schema sees it.
  const { AppModule } = await import('./app.module');
  const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  const { getEnv } = await import('./config/env');
  const { BASE_PRISMA } = await import('./prisma/prisma.module');
  const { registerWorkerGauges, startMetricsServer } = await import('./observability/metrics');
  registerWorkerGauges(app.get(BASE_PRISMA));
  startMetricsServer(getEnv().METRICS_PORT);
  app.get(Logger).log('Worker started');
}

void bootstrap();
