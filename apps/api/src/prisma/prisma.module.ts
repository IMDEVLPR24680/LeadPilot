import { Global, Inject, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { getEnv } from '../config/env';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { AppPrismaClient, createAppPrisma } from './prisma.extension';

/** Extended client: encryption + audit. Use this everywhere. */
export const PRISMA = Symbol('PRISMA');
/** Raw client without the extension. Only for the audit service and health checks. */
export const BASE_PRISMA = Symbol('BASE_PRISMA');

@Injectable()
class PrismaLifecycle implements OnModuleDestroy {
  constructor(@Inject(BASE_PRISMA) private readonly base: PrismaClient) {}
  async onModuleDestroy(): Promise<void> {
    await this.base.$disconnect();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: FieldCrypto,
      useFactory: () => {
        const env = getEnv();
        return new FieldCrypto(env.DATA_ENCRYPTION_KEY, env.BLIND_INDEX_KEY);
      },
    },
    {
      provide: BASE_PRISMA,
      useFactory: () => new PrismaClient({ datasourceUrl: getEnv().DATABASE_URL }),
    },
    {
      provide: PRISMA,
      inject: [BASE_PRISMA, FieldCrypto],
      useFactory: (base: PrismaClient, crypto: FieldCrypto): AppPrismaClient => createAppPrisma(base, crypto),
    },
    PrismaLifecycle,
  ],
  exports: [PRISMA, BASE_PRISMA, FieldCrypto],
})
export class PrismaModule {}
