/**
 * Checks a restored copy of the database (the monthly restore drill,
 * infra/scripts/restore-drill.sh, and the same steps after a real restore).
 *
 *   1. Row counts of the main tables are close to the live database's.
 *   2. A sample of encrypted values decrypts with the current key.
 *   3. Erasures (GDPR deletions) are applied again: every person on the live
 *      suppression list with reason dsr_delete is erased from the copy, because
 *      a restore can bring back data erased after the restore point.
 *
 * Env: the usual database settings point at the LIVE database; DRILL_DB_HOST
 * (or DRILL_DATABASE_URL) points at the copy. Exit code 0 = pass.
 */
import { PrismaClient } from '@prisma/client';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { getEnv } from '../config/env';
import { eraseContacts } from '../leads/erasure';

const TABLES = ['companies', 'contacts', 'campaigns', 'campaign_recipients', 'conversations', 'messages', 'crm_leads', 'users', 'suppression_list'] as const;

export interface RestoreCheckReport {
  counts: { table: string; live: number; copy: number; ok: boolean }[];
  decrypted: { checked: number; failed: number };
  erasures: { people: number; contactsDeleted: number; companiesCleared: number };
  pass: boolean;
}

async function count(db: PrismaClient, table: string): Promise<number> {
  const rows = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM "${table}"`);
  return Number(rows[0]?.n ?? 0);
}

/** A copy a few minutes old may differ a little; it must not be empty or far off. */
export function countsClose(live: number, copy: number): boolean {
  // A small table (a few new suppressions since the restore point) may well be empty in the copy.
  return Math.abs(live - copy) <= Math.max(50, live * 0.05);
}

/** Erases, in the copy, everyone the live database erased (by blind index; no readable data needed). */
export async function reapplyErasures(live: PrismaClient, copy: PrismaClient) {
  const erased = await live.suppressionEntry.findMany({ where: { reason: 'dsr_delete' }, select: { channel: true, valueHash: true } });
  const emailHashes = erased.filter((e) => e.channel === 'email').map((e) => e.valueHash);
  const phoneHashes = erased.filter((e) => e.channel === 'whatsapp').map((e) => e.valueHash);
  if (!erased.length) return { people: 0, contactsDeleted: 0, companiesCleared: 0 };
  // The same steps as a live erasure (PrivacyService.erase), for everyone at once.
  return copy.$transaction(
    async (tx) => {
      const contacts = await eraseContacts(tx, { OR: [{ emailHash: { in: emailHashes } }, { phoneHash: { in: phoneHashes } }] });
      const byEmail = await tx.company.updateMany({ where: { emailHash: { in: emailHashes } }, data: { email: null, emailHash: null } });
      const byPhone = await tx.company.updateMany({ where: { phoneHash: { in: phoneHashes } }, data: { phoneE164: null, phoneHash: null } });
      for (const e of erased) {
        await tx.suppressionEntry.upsert({
          where: { channel_valueHash: { channel: e.channel, valueHash: e.valueHash } },
          create: { channel: e.channel, valueHash: e.valueHash, reason: 'dsr_delete' },
          update: { reason: 'dsr_delete' },
        });
      }
      return { people: erased.length, contactsDeleted: contacts.contactsDeleted, companiesCleared: byEmail.count + byPhone.count };
    },
    { timeout: 10 * 60_000 },
  );
}

export async function restoreCheck(live: PrismaClient, copy: PrismaClient, crypto: FieldCrypto): Promise<RestoreCheckReport> {
  const counts = [];
  for (const table of TABLES) {
    const [l, c] = await Promise.all([count(live, table), count(copy, table)]);
    counts.push({ table, live: l, copy: c, ok: countsClose(l, c) });
  }

  // Raw client: values come back as stored, so decrypting them is the test.
  const sample = await copy.contact.findMany({ take: 200, orderBy: { createdAt: 'desc' }, select: { name: true, email: true } });
  let checked = 0;
  let failed = 0;
  for (const value of sample.flatMap((c) => [c.name, c.email])) {
    if (!FieldCrypto.isEncrypted(value)) continue;
    checked++;
    try {
      crypto.decrypt(value);
    } catch {
      failed++;
    }
  }

  const erasures = await reapplyErasures(live, copy);
  return { counts, decrypted: { checked, failed }, erasures, pass: counts.every((c) => c.ok) && failed === 0 };
}

function drillUrl(liveUrl: string): string {
  if (process.env.DRILL_DATABASE_URL) return process.env.DRILL_DATABASE_URL;
  const host = process.env.DRILL_DB_HOST;
  if (!host) throw new Error('Set DRILL_DB_HOST or DRILL_DATABASE_URL to the restored copy');
  const url = new URL(liveUrl);
  url.hostname = host;
  return url.toString();
}

async function main(): Promise<void> {
  const env = getEnv();
  const live = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  const copy = new PrismaClient({ datasourceUrl: drillUrl(env.DATABASE_URL) });
  try {
    const report = await restoreCheck(live, copy, new FieldCrypto(env.DATA_ENCRYPTION_KEY, env.BLIND_INDEX_KEY));
    // Counts and totals only: no personal data in the drill log.
    process.stdout.write(`${JSON.stringify({ msg: 'restore.check', restoreTime: process.env.DRILL_RESTORE_TIME, ...report })}\n`);
    process.exitCode = report.pass ? 0 : 1;
  } finally {
    await Promise.all([live.$disconnect(), copy.$disconnect()]);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(JSON.stringify({ msg: 'restore.check failed', error: String(err) }));
    process.exit(1);
  });
}
