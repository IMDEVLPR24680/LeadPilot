import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { REDIS } from '../redis/redis.module';

const key = (roleId: string) => `perm:role:${roleId}`;

/** Role → permission keys, cached in Redis and busted on every role change. */
@Injectable()
export class PermissionCacheService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async forRole(roleId: string): Promise<string[]> {
    const cached = await this.redis.get(key(roleId)).catch(() => null);
    if (cached) return JSON.parse(cached) as string[];
    const rows = await this.prisma.rolePermission.findMany({
      where: { roleId },
      select: { permission: { select: { key: true } } },
    });
    const perms = rows.map((r) => r.permission.key).sort();
    await this.redis.set(key(roleId), JSON.stringify(perms), 'EX', 600).catch(() => undefined);
    return perms;
  }

  async bust(roleId: string): Promise<void> {
    await this.redis.del(key(roleId)).catch(() => undefined);
  }
}
