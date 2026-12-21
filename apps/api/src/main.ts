import './observability/instrument-api';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import { getEnv } from './config/env';
import { AppModule } from './app.module';
import { buildOpenApi, configureApp } from './setup';
import { startMetricsServer } from './observability/metrics';

async function bootstrap(): Promise<void> {
  const env = getEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true, rawBody: true });
  app.useLogger(app.get(Logger));
  configureApp(app);

  if (env.NODE_ENV !== 'production') {
    SwaggerModule.setup('docs', app, buildOpenApi(app), { jsonDocumentUrl: 'docs/openapi.json' });
  }

  await app.listen(env.API_PORT, '0.0.0.0');
  startMetricsServer(env.METRICS_PORT);
  app.get(Logger).log(`API listening on :${env.API_PORT} (DRY_RUN=${env.DRY_RUN})`);
}

void bootstrap();
