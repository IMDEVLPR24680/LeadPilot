import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import type { SecuritySettings } from '@leadpilot/shared';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';

// OWASP-recommended argon2id parameters (19 MiB, 2 iterations).
const ARGON_OPTIONS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

/** Used to keep login timing the same whether or not the account exists. */
let dummyHash: Promise<string> | undefined;

export interface PolicyViolation {
  code: string;
  message: string;
}

/** Pure policy check; history is checked separately because it needs hashing. */
export function checkPasswordPolicy(
  password: string,
  settings: Pick<SecuritySettings, 'passwordMinLength'>,
  context: { email?: string; name?: string } = {},
): PolicyViolation[] {
  const v: PolicyViolation[] = [];
  if (password.length < settings.passwordMinLength) {
    v.push({ code: 'TOO_SHORT', message: `Use at least ${settings.passwordMinLength} characters` });
  }
  if (password.length > 128) v.push({ code: 'TOO_LONG', message: 'Use at most 128 characters' });
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(password)).length;
  if (classes < 3) {
    v.push({ code: 'TOO_SIMPLE', message: 'Mix at least three of: lowercase, uppercase, digits, symbols' });
  }
  const lower = password.toLowerCase();
  const local = context.email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 3 && lower.includes(local)) {
    v.push({ code: 'CONTAINS_EMAIL', message: 'Do not include your email address' });
  }
  for (const part of context.name?.toLowerCase().split(/\s+/) ?? []) {
    if (part.length >= 3 && lower.includes(part)) {
      v.push({ code: 'CONTAINS_NAME', message: 'Do not include your name' });
      break;
    }
  }
  if (/^(.)\1+$/.test(password) || ['password', 'leadpilot', 'qwerty', '123456'].some((w) => lower.includes(w))) {
    v.push({ code: 'TOO_COMMON', message: 'Avoid common words and repeated characters' });
  }
  return v;
}

@Injectable()
export class PasswordService {
  constructor(@Inject(PRISMA) private readonly prisma: AppPrismaClient) {}

  hash(password: string): Promise<string> {
    return argon2.hash(password, ARGON_OPTIONS);
  }

  async verify(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  }

  /** Burns the same time as a real verify, for unknown accounts. */
  async verifyDummy(password: string): Promise<void> {
    dummyHash ??= argon2.hash('dummy-password-for-timing', ARGON_OPTIONS);
    await this.verify(await dummyHash, password);
  }

  /** Throws 400 with all violations, including reuse of a recent password. */
  async assertAcceptable(
    userId: string | null,
    password: string,
    settings: SecuritySettings,
    context: { email?: string; name?: string },
  ): Promise<void> {
    const violations = checkPasswordPolicy(password, settings, context);
    if (userId && settings.passwordHistoryCount > 0) {
      const history = await this.prisma.passwordHistory.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: settings.passwordHistoryCount,
      });
      for (const h of history) {
        if (await this.verify(h.passwordHash, password)) {
          violations.push({
            code: 'REUSED',
            message: `Do not reuse any of your last ${settings.passwordHistoryCount} passwords`,
          });
          break;
        }
      }
    }
    if (violations.length) {
      throw new BadRequestException({
        code: 'PASSWORD_POLICY',
        message: 'The password does not meet the policy',
        errors: violations.map((x) => ({ path: 'password', message: x.message, code: x.code })),
      });
    }
  }
}
