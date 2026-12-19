import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { BASE_PRISMA } from '../prisma/prisma.module';
import { REDIS } from '../redis/redis.module';
import { Public } from '../rbac/decorators';
import { getEnv } from '../config/env';

@ApiTags('health')
@Public()
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    @Inject(BASE_PRISMA) private readonly prisma: PrismaClient,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Get('live')
  live() {
    // dryRun drives the console's DRY RUN badge.
    return { status: 'ok', dryRun: getEnv().DRY_RUN };
  }

  @Get('ready')
  async ready() {
    const checks: Record<string, 'ok' | 'fail'> = {};
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      checks.database = 'ok';
    } catch {
      checks.database = 'fail';
    }
    try {
      checks.redis = (await this.redis.ping()) === 'PONG' ? 'ok' : 'fail';
    } catch {
      checks.redis = 'fail';
    }
    const ok = Object.values(checks).every((v) => v === 'ok');
    const body = { status: ok ? 'ok' : 'degraded', checks, dryRun: getEnv().DRY_RUN };
    if (!ok) throw new ServiceUnavailableException(body);
    return body;
  }
}
