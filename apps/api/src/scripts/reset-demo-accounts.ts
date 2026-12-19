/**
 * Puts the seeded demo accounts back to their seeded state: no 2FA, no
 * lockout, active, no forced password change. Used by the API e2e suite and,
 * through `pnpm demo:reset`, before re-running the browser tests.
 * Refuses to run in production.
 */
import { PrismaClient } from '@prisma/client';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { getEnv } from '../config/env';

export const DEMO_ACCOUNT_EMAILS = [
  'ops.admin@leadpilot.local',
  'campaigns@leadpilot.local',
  'sales.textile@leadpilot.local',
  'sales.textile2@leadpilot.local',
  'sales.it@leadpilot.local',
  'viewer@leadpilot.local',
];

export async function resetDemoAccounts(db: PrismaClient, crypto: FieldCrypto, adminEmail: string): Promise<number> {
  const hashes = [adminEmail, ...DEMO_ACCOUNT_EMAILS].map((e) => crypto.blindIndex(e));
  const users = await db.user.findMany({ where: { emailHash: { in: hashes } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  await db.twofaSecret.deleteMany({ where: { userId: { in: ids } } });
  await db.user.updateMany({
    where: { id: { in: ids } },
    data: { twofaEnabled: false, failedLoginCount: 0, lockedUntil: null, status: 'active', mustChangePassword: false },
  });
  return ids.length;
}

async function main(): Promise<void> {
  const env = getEnv();
  if (env.NODE_ENV === 'production') throw new Error('demo:reset refuses to run in production');
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  try {
    const n = await resetDemoAccounts(
      db,
      new FieldCrypto(env.DATA_ENCRYPTION_KEY, env.BLIND_INDEX_KEY),
      process.env.SEED_ADMIN_EMAIL || 'admin@leadpilot.local',
    );
    console.warn(`Reset ${n} demo accounts.`);
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
