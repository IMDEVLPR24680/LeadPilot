import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import {
  DEFAULT_SECURITY_SETTINGS,
  SecuritySettings,
  securitySettingsSchema,
} from '@leadpilot/shared';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { REDIS } from '../redis/redis.module';

const CACHE_KEY = 'security:settings';
const ROW_KEY = 'security';

@Injectable()
export class SecuritySettingsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async get(): Promise<SecuritySettings> {
    const cached = await this.redis.get(CACHE_KEY).catch(() => null);
    if (cached) return { ...DEFAULT_SECURITY_SETTINGS, ...(JSON.parse(cached) as Partial<SecuritySettings>) };

    const row = await this.prisma.securitySetting.findUnique({ where: { key: ROW_KEY } });
    const parsed = securitySettingsSchema.safeParse({ ...DEFAULT_SECURITY_SETTINGS, ...((row?.value as object) ?? {}) });
    const settings = parsed.success ? parsed.data : DEFAULT_SECURITY_SETTINGS;
    await this.redis.set(CACHE_KEY, JSON.stringify(settings), 'EX', 300).catch(() => undefined);
    return settings;
  }

  async update(settings: SecuritySettings): Promise<SecuritySettings> {
    await this.prisma.securitySetting.upsert({
      where: { key: ROW_KEY },
      create: { key: ROW_KEY, value: settings },
      update: { value: settings },
    });
    await this.redis.del(CACHE_KEY).catch(() => undefined);
    return settings;
  }

  async isTwofaRequired(roleSlug: string): Promise<boolean> {
    return (await this.get()).require2faRoles.includes(roleSlug);
  }
}
