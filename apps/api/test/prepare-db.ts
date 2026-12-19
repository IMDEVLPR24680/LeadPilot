/**
 * Prepares the e2e database with the same settings the e2e tests use
 * (test/setup-env.ts): applies migrations, the audit append-only trigger and
 * the seed. Run with `pnpm test:e2e:prepare`. Safe to re-run.
 */
import './setup-env';
import { execSync } from 'node:child_process';

const run = (cmd: string) => execSync(cmd, { stdio: 'inherit', env: process.env });

console.warn(`Preparing ${process.env.DATABASE_URL?.replace(/\/\/[^@]*@/, '//***@')}`);
run('pnpm exec prisma migrate deploy');
run('pnpm exec prisma db execute --file prisma/sql/001_audit_append_only.sql --schema prisma/schema.prisma');
run('pnpm exec prisma db seed');
