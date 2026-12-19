import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import * as QRCode from 'qrcode';
import type { LoginResult, MeResponse, TwofaSetupResponse } from '@leadpilot/shared';
import { getEnv } from '../config/env';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { AuditService } from '../audit/audit.service';
import { PermissionCacheService } from '../rbac/permission-cache.service';
import { SecuritySettingsService } from '../security/security-settings.service';
import { PasswordService } from './password.service';
import { IssuedTokens, TokenService } from './token.service';
import { generateTotpSecret, otpauthUrl, verifyTotp } from './totp';

export interface ClientMeta {
  ip?: string;
  userAgent?: string;
}

export type LoginOutcome =
  | { kind: 'session'; tokens: IssuedTokens; me: MeResponse }
  | { kind: 'challenge'; result: Extract<LoginResult, { challengeToken: string }> };

const INVALID_CREDENTIALS = () =>
  new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect' });

const RECOVERY_CODE_COUNT = 10;

function newRecoveryCode(): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(10);
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
  return `${chars.slice(0, 5)}-${chars.slice(5)}`;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly crypto: FieldCrypto,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly perms: PermissionCacheService,
    private readonly settings: SecuritySettingsService,
  ) {}

  // ── Login ─────────────────────────────────────────────────────────────────

  async login(email: string, password: string, meta: ClientMeta): Promise<LoginOutcome> {
    const user = await this.prisma.user.findUnique({
      where: { emailHash: this.crypto.blindIndex(email) },
      include: { role: true },
    });

    if (!user || user.deletedAt) {
      await this.passwords.verifyDummy(password);
      await this.audit.record({ action: 'login_failed', entity: 'User', actor: { type: 'system' }, after: { reason: 'unknown_account' } });
      throw INVALID_CREDENTIALS();
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await this.audit.record({ action: 'login_blocked_locked', entity: 'User', entityId: user.id, actor: { type: 'user', id: user.id } });
      throw new HttpException(
        { code: 'ACCOUNT_LOCKED', message: 'Too many failed attempts. Try again later.', lockedUntil: user.lockedUntil },
        HttpStatus.LOCKED,
      );
    }

    const ok = await this.passwords.verify(user.passwordHash, password);
    if (!ok) {
      const settings = await this.settings.get();
      const failures = user.failedLoginCount + 1;
      const lock = failures >= settings.lockoutThreshold;
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginCount: lock ? 0 : failures,
          lockedUntil: lock ? new Date(Date.now() + settings.lockoutMinutes * 60_000) : user.lockedUntil,
        },
      });
      await this.audit.record({
        action: lock ? 'account_locked' : 'login_failed',
        entity: 'User',
        entityId: user.id,
        actor: { type: 'user', id: user.id },
        after: { failures },
      });
      throw INVALID_CREDENTIALS();
    }

    if (user.status !== 'active') {
      await this.audit.record({ action: 'login_blocked_disabled', entity: 'User', entityId: user.id, actor: { type: 'user', id: user.id } });
      throw new ForbiddenException({ code: 'ACCOUNT_DISABLED', message: 'This account is disabled' });
    }

    if (user.failedLoginCount > 0 || user.lockedUntil) {
      await this.prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null } });
    }

    if (user.twofaEnabled) {
      return { kind: 'challenge', result: { status: 'mfa_required', challengeToken: await this.tokens.signChallenge(user.id, 'mfa') } };
    }
    if (await this.settings.isTwofaRequired(user.role.slug)) {
      return {
        kind: 'challenge',
        result: { status: 'mfa_setup_required', challengeToken: await this.tokens.signChallenge(user.id, 'mfa_setup') },
      };
    }
    return this.startSession(user.id, meta, 'password');
  }

  async verifySecondFactor(challengeToken: string, code: string, meta: ClientMeta): Promise<LoginOutcome> {
    const { sub } = await this.tokens.verifyChallenge(challengeToken, 'mfa');
    const twofa = await this.prisma.twofaSecret.findUnique({ where: { userId: sub } });
    if (!twofa?.confirmedAt) throw new UnauthorizedException({ code: 'MFA_NOT_SET_UP', message: '2FA is not set up' });

    const usedRecovery = await this.checkCode(sub, twofa, code);
    if (!usedRecovery.ok) {
      await this.audit.record({ action: 'mfa_failed', entity: 'User', entityId: sub, actor: { type: 'user', id: sub } });
      throw new UnauthorizedException({ code: 'MFA_INVALID', message: 'That code is not valid' });
    }
    return this.startSession(sub, meta, usedRecovery.recovery ? 'recovery_code' : 'totp');
  }

  /** Accepts a TOTP code (with replay protection) or a single-use recovery code. */
  private async checkCode(
    userId: string,
    twofa: { secret: string; lastUsedStep: number | null; recoveryCodes: string[] },
    code: string,
  ): Promise<{ ok: boolean; recovery?: boolean }> {
    if (/^\d{6}$/.test(code)) {
      const step = verifyTotp(twofa.secret, code);
      if (step === null || (twofa.lastUsedStep !== null && step <= twofa.lastUsedStep)) return { ok: false };
      await this.prisma.twofaSecret.update({ where: { userId }, data: { lastUsedStep: step } });
      return { ok: true };
    }
    const normalised = code.trim().toLowerCase();
    for (const hash of twofa.recoveryCodes) {
      if (await this.passwords.verify(hash, normalised)) {
        await this.prisma.twofaSecret.update({
          where: { userId },
          data: { recoveryCodes: twofa.recoveryCodes.filter((h) => h !== hash) },
        });
        await this.audit.record({
          action: 'recovery_code_used',
          entity: 'User',
          entityId: userId,
          actor: { type: 'user', id: userId },
          after: { remaining: twofa.recoveryCodes.length - 1 },
        });
        return { ok: true, recovery: true };
      }
    }
    return { ok: false };
  }

  private async startSession(userId: string, meta: ClientMeta, method: string): Promise<LoginOutcome> {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { lastLoginAt: new Date() },
      include: { role: true },
    });
    const tokens = await this.tokens.createSession(user, meta);
    await this.audit.record({
      action: 'login',
      entity: 'User',
      entityId: user.id,
      actor: { type: 'user', id: user.id },
      after: { method, sessionId: tokens.sessionId },
    });
    return { kind: 'session', tokens, me: await this.me(user.id) };
  }

  // ── Forced 2FA setup (role requires it, user hasn't set it up) ────────────

  async forcedSetup(challengeToken: string): Promise<TwofaSetupResponse> {
    const { sub } = await this.tokens.verifyChallenge(challengeToken, 'mfa_setup');
    return this.beginSetup(sub);
  }

  async forcedEnable(challengeToken: string, code: string, meta: ClientMeta): Promise<{ outcome: LoginOutcome; recoveryCodes: string[] }> {
    const { sub } = await this.tokens.verifyChallenge(challengeToken, 'mfa_setup');
    const recoveryCodes = await this.confirmSetup(sub, code);
    return { outcome: await this.startSession(sub, meta, 'totp_enrolment'), recoveryCodes };
  }

  // ── Self-service 2FA ──────────────────────────────────────────────────────

  async beginSetup(userId: string): Promise<TwofaSetupResponse> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.twofaEnabled) throw new BadRequestException({ code: 'MFA_ALREADY_ENABLED', message: '2FA is already on' });
    const secret = generateTotpSecret();
    await this.prisma.twofaSecret.upsert({
      where: { userId },
      create: { userId, secret, recoveryCodes: [] },
      update: { secret, recoveryCodes: [], confirmedAt: null, lastUsedStep: null },
    });
    const url = otpauthUrl({ secret, accountName: user.email, issuer: getEnv().APP_NAME });
    return { otpauthUrl: url, qrDataUrl: await QRCode.toDataURL(url, { margin: 1, width: 220 }), secret };
  }

  /** Confirms a pending secret with a code and returns fresh recovery codes (shown once). */
  async confirmSetup(userId: string, code: string): Promise<string[]> {
    const twofa = await this.prisma.twofaSecret.findUnique({ where: { userId } });
    if (!twofa || twofa.confirmedAt) {
      throw new BadRequestException({ code: 'MFA_NO_PENDING_SETUP', message: 'Start 2FA setup first' });
    }
    const step = verifyTotp(twofa.secret, code);
    if (step === null) throw new BadRequestException({ code: 'MFA_INVALID', message: 'That code is not valid' });

    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    const hashes = await Promise.all(codes.map((c) => this.passwords.hash(c)));
    await this.prisma.twofaSecret.update({
      where: { userId },
      data: { confirmedAt: new Date(), lastUsedStep: step, recoveryCodes: hashes },
    });
    await this.prisma.user.update({ where: { id: userId }, data: { twofaEnabled: true } });
    await this.audit.record({ action: '2fa_enabled', entity: 'User', entityId: userId });
    return codes;
  }

  async disable2fa(userId: string, password: string, code: string, roleSlug: string): Promise<void> {
    if (await this.settings.isTwofaRequired(roleSlug)) {
      throw new ForbiddenException({ code: 'MFA_REQUIRED_FOR_ROLE', message: 'Your role requires 2FA' });
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { twofa: true } });
    if (!user.twofa?.confirmedAt) throw new BadRequestException({ code: 'MFA_NOT_ENABLED', message: '2FA is not on' });
    if (!(await this.passwords.verify(user.passwordHash, password))) throw INVALID_CREDENTIALS();
    if (!(await this.checkCode(userId, user.twofa, code)).ok) {
      throw new BadRequestException({ code: 'MFA_INVALID', message: 'That code is not valid' });
    }
    await this.prisma.twofaSecret.delete({ where: { userId } });
    await this.prisma.user.update({ where: { id: userId }, data: { twofaEnabled: false } });
    await this.audit.record({ action: '2fa_disabled', entity: 'User', entityId: userId });
  }

  async regenerateRecoveryCodes(userId: string, code: string): Promise<string[]> {
    const twofa = await this.prisma.twofaSecret.findUnique({ where: { userId } });
    if (!twofa?.confirmedAt) throw new BadRequestException({ code: 'MFA_NOT_ENABLED', message: '2FA is not on' });
    const step = verifyTotp(twofa.secret, code);
    if (step === null || (twofa.lastUsedStep !== null && step <= twofa.lastUsedStep)) {
      throw new BadRequestException({ code: 'MFA_INVALID', message: 'That code is not valid' });
    }
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    const hashes = await Promise.all(codes.map((c) => this.passwords.hash(c)));
    await this.prisma.twofaSecret.update({ where: { userId }, data: { recoveryCodes: hashes, lastUsedStep: step } });
    await this.audit.record({ action: 'recovery_codes_regenerated', entity: 'User', entityId: userId });
    return codes;
  }

  // ── Passwords ─────────────────────────────────────────────────────────────

  async changePassword(userId: string, current: string, next: string, meta: ClientMeta): Promise<LoginOutcome> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await this.passwords.verify(user.passwordHash, current))) {
      throw new BadRequestException({ code: 'CURRENT_PASSWORD_WRONG', message: 'Current password is incorrect' });
    }
    const settings = await this.settings.get();
    await this.passwords.assertAcceptable(userId, next, settings, { email: user.email, name: user.name });
    const hash = await this.passwords.hash(next);
    await this.prisma.passwordHistory.create({ data: { userId, passwordHash: user.passwordHash } });
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: hash, passwordChangedAt: new Date(), mustChangePassword: false },
    });
    // Every session ends (other devices included); this device gets a fresh one
    // whose access token no longer carries the pending-change flag.
    await this.tokens.revokeAllForUser(userId, 'password_change');
    await this.audit.record({ action: 'password_changed', entity: 'User', entityId: userId });
    return this.startSession(userId, meta, 'password_change');
  }

  // ── Profile ───────────────────────────────────────────────────────────────

  async me(userId: string): Promise<MeResponse> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, include: { role: true } });
    if (!user || user.deletedAt) throw new NotFoundException();
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: { id: user.role.id, name: user.role.name, slug: user.role.slug, dataScope: user.role.dataScope },
      permissions: await this.perms.forRole(user.roleId),
      twofaEnabled: user.twofaEnabled,
      mustChangePassword: user.mustChangePassword,
    };
  }
}
