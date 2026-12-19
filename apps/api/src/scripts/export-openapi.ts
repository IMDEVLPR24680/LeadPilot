/**
 * Writes docs/openapi.json without starting a server.
 * Usage: pnpm --filter @leadpilot/api build && pnpm --filter @leadpilot/api openapi:export
 * Needs DATABASE_URL etc. to pass env validation, but does not connect to anything.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppModule } from '../app.module';
import { buildOpenApi, configureApp } from '../setup';

async function main(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: false, abortOnError: false, preview: true });
  configureApp(app);
  const doc = buildOpenApi(app);
  const out = resolve(__dirname, '../../../../docs/openapi.json');
  mkdirSync(resolve(out, '..'), { recursive: true });
  writeFileSync(out, JSON.stringify(doc, null, 2));
  await app.close();
  console.warn(`Wrote ${out}`);
}

void main();
