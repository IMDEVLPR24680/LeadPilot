import { Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { decryptDeep, redactForAudit } from './prisma.extension';

const crypto = new FieldCrypto(randomBytes(32).toString('base64'), randomBytes(32).toString('base64'));

describe('decryptDeep', () => {
  it('decrypts nested values and leaves the rest alone', () => {
    const created = new Date();
    const row = {
      id: 'u1',
      email: crypto.encrypt('a@b.com'),
      createdAt: created,
      role: { name: 'Admin' },
      sessions: [{ note: crypto.encrypt('x') }],
    };
    const out = decryptDeep(crypto, row);
    expect(out.email).toBe('a@b.com');
    expect(out.createdAt).toBe(created);
    expect(out.role.name).toBe('Admin');
    expect(out.sessions[0]!.note).toBe('x');
  });
});

describe('redactForAudit', () => {
  it('redacts encrypted fields, hashes and secrets', () => {
    const out = redactForAudit('User', {
      id: 'u1',
      email: 'enc:v1:...',
      emailHash: 'abc',
      passwordHash: 'argon',
      name: 'Ali',
      lockedUntil: null,
    }) as Record<string, unknown>;
    expect(out).toEqual({
      id: 'u1',
      email: '[redacted]',
      emailHash: '[redacted]',
      passwordHash: '[redacted]',
      name: 'Ali',
      lockedUntil: null,
    });
  });

  it('serialises BigInt and Date', () => {
    const d = new Date('2026-01-01T00:00:00Z');
    expect(redactForAudit('AuditLog', { id: 5n, at: d })).toEqual({ id: '5', at: '2026-01-01T00:00:00.000Z' });
    expect(redactForAudit('CroSettings', { dailyBudgetUsd: new Prisma.Decimal('5.5') })).toEqual({ dailyBudgetUsd: '5.5' });
  });

  it('returns undefined for empty input', () => {
    expect(redactForAudit('User', undefined)).toBeUndefined();
    expect(redactForAudit('User', null)).toBeUndefined();
  });
});
