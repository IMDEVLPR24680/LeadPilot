import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { getEnv } from './config/env';
import { RequestContext } from './common/context/request-context';
import { ProblemFilter } from './common/filters/problem.filter';
import { PrismaModule } from './prisma/prisma.module';
import { REDIS, RedisModule } from './redis/redis.module';
import { RedisThrottlerStorage } from './redis/throttler-storage';
import type Redis from 'ioredis';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { RolesModule } from './roles/roles.module';
import { GroupsModule } from './groups/groups.module';
import { SecurityModule } from './security/security.module';
import { NotificationsModule } from './notifications/notifications.module';
import { IndustriesModule } from './industries/industries.module';
import { ExtractionModule } from './extraction/extraction.module';
import { LeadsModule } from './leads/leads.module';
import { MessagingModule } from './messaging/messaging.module';
import { CrmModule } from './crm/crm.module';
import { CroModule } from './cro/cro.module';
import { OutboxModule } from './automation/outbox';
import { AutomationModule } from './automation/automation.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { MaintenanceModule } from './maintenance/maintenance.module';
import { HealthController } from './health/health.controller';
import { AuthGuard } from './rbac/auth.guard';
import { PermissionsGuard } from './rbac/permissions.guard';

const env = getEnv();

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: env.LOG_LEVEL,
        // Structured JSON by default; LOG_PRETTY=true for human-readable local logs.
        transport: env.LOG_PRETTY ? { target: 'pino-pretty', options: { singleLine: true } } : undefined,
        customProps: () => {
          const ctx = RequestContext.get();
          return { requestId: ctx?.requestId, actorId: ctx?.actor?.id };
        },
        redact: {
          paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', 'req.body.password'],
          censor: '[redacted]',
        },
        autoLogging: { ignore: (req) => req.url?.startsWith('/api/v1/health') ?? false },
      },
    }),
    // RATE_LIMIT_PER_MINUTE (default 300) requests / minute / IP. Auth endpoints tighten this.
    // Counters live in Redis, so the limit holds across API instances (P6).
    ThrottlerModule.forRootAsync({
      inject: [REDIS],
      useFactory: (redis: Redis) => ({
        throttlers: [{ ttl: 60_000, limit: env.RATE_LIMIT_PER_MINUTE }],
        storage: new RedisThrottlerStorage(redis),
        // e2e suites sign in many times from one IP; account lockout is still tested.
        skipIf: () => env.NODE_ENV === 'test',
      }),
    }),
    PrismaModule,
    RedisModule,
    AuditModule,
    AuthModule,
    UsersModule,
    RolesModule,
    GroupsModule,
    SecurityModule,
    ScheduleModule.forRoot(),
    NotificationsModule,
    IndustriesModule,
    ExtractionModule,
    LeadsModule,
    MessagingModule,
    OutboxModule,
    AutomationModule,
    AnalyticsModule,
    MaintenanceModule,
    CrmModule,
    CroModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: ProblemFilter },
    // Order matters: rate limit → authenticate → authorise.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
