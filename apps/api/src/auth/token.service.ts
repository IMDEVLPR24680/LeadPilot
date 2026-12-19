import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { getEnv } from '../config/env';
import { randomToken, sha256Hex } from '../common/crypto/field-crypto';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { REDIS } from '../redis/redis.module';
import { AuditService } from '../audit/audit.service';

export interface AccessClaims {
  sub: string;
  sid: string;
  rid: string;
  rsl: string;
  /** Present when the user must change a temporary password first. */
  pwc?: true;
  typ: 'access';
}

export type ChallengeType = 'mfa' | 'mfa_setup';
export interface ChallengeClaims {
  sub: string;
  typ: ChallengeType;
}

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  sessionId: string;
  expiresIn: number;
}

interface SessionSubject {
  id: string;
  roleId: string;
  role: { slug: string };
  mustChangePassword: boolean;
}

const revokedKey = (sid: string) => `revoked:sid:${sid}`;
const DAY = 86_400_000;

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly audit: AuditService,
  ) {}

  // ── Challenge tokens (between password and 2FA) ───────────────────────────

  signChallenge(userId: string, typ: ChallengeType): Promise<string> {
    return this.jwt.signAsync({ sub: userId, typ } satisfies ChallengeClaims, {
      secret: getEnv().JWT_CHALLENGE_SECRET,
      expiresIn: '5m',
    });
  }

  async verifyChallenge(token: string, typ: ChallengeType): Promise<ChallengeClaims> {
    try {
      const claims = await this.jwt.verifyAsync<ChallengeClaims>(token, { secret: getEnv().JWT_CHALLENGE_SECRET });
      if (claims.typ !== typ) throw new Error('wrong type');
      return claims;
    } catch {
      throw new UnauthorizedException({ code: 'CHALLENGE_INVALID', message: 'Sign-in expired. Start again.' });
    }
  }

  // ── Access tokens ─────────────────────────────────────────────────────────

  async verifyAccess(token: string): Promise<AccessClaims> {
    let claims: AccessClaims;
    try {
      claims = await this.jwt.verifyAsync<AccessClaims>(token, { secret: getEnv().JWT_ACCESS_SECRET });
    } catch {
      throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Not signed in' });
    }
    if (claims.typ !== 'access') throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Not signed in' });
    if (await this.redis.exists(revokedKey(claims.sid))) {
      throw new UnauthorizedException({ code: 'SESSION_REVOKED', message: 'Session ended' });
    }
    return claims;
  }

  private signAccess(user: SessionSubject, sessionId: string): Promise<string> {
    const claims: AccessClaims = {
      sub: user.id,
      sid: sessionId,
      rid: user.roleId,
      rsl: user.role.slug,
      typ: 'access',
      ...(user.mustChangePassword ? { pwc: true as const } : {}),
    };
    return this.jwt.signAsync(claims, {
      secret: getEnv().JWT_ACCESS_SECRET,
      expiresIn: getEnv().ACCESS_TOKEN_TTL_SECONDS,
    });
  }

  // ── Sessions & refresh rotation ───────────────────────────────────────────

  async createSession(user: SessionSubject, meta: { ip?: string; userAgent?: string }): Promise<IssuedTokens> {
    const env = getEnv();
    const now = Date.now();
    const absolute = new Date(now + env.REFRESH_TOKEN_ABSOLUTE_DAYS * DAY);
    return this.issue(user, randomUUID(), absolute, meta);
  }

  private async issue(
    user: SessionSubject,
    familyId: string,
    absoluteExpiresAt: Date,
    meta: { ip?: string; userAgent?: string },
  ): Promise<IssuedTokens> {
    const env = getEnv();
    const refreshToken = randomToken(32);
    const sliding = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * DAY);
    const expiresAt = sliding < absoluteExpiresAt ? sliding : absoluteExpiresAt;
    const session = await this.prisma.session.create({
      data: {
        userId: user.id,
        familyId,
        refreshTokenHash: sha256Hex(refreshToken),
        ip: meta.ip ?? null,
        userAgent: meta.userAgent?.slice(0, 300) ?? null,
        expiresAt,
        absoluteExpiresAt,
      },
    });
    return {
      accessToken: await this.signAccess(user, session.id),
      refreshToken,
      refreshExpiresAt: expiresAt,
      sessionId: session.id,
      expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  /**
   * Rotates a refresh token. Presenting a token that was already rotated is
   * treated as theft: the whole family is revoked.
   */
  async rotate(refreshToken: string, meta: { ip?: string; userAgent?: string }): Promise<IssuedTokens & { userId: string }> {
    const invalid = () => new UnauthorizedException({ code: 'REFRESH_INVALID', message: 'Session expired. Sign in again.' });
    const session = await this.prisma.session.findUnique({
      where: { refreshTokenHash: sha256Hex(refreshToken) },
      include: { user: { include: { role: true } } },
    });
    if (!session) throw invalid();

    if (session.revokedAt) {
      if (session.revokedReason === 'rotated') {
        await this.revokeFamily(session.familyId, 'reuse_detected');
        await this.audit.record({
          action: 'token_reuse_detected',
          entity: 'Session',
          entityId: session.id,
          actor: { type: 'user', id: session.userId },
          after: { familyId: session.familyId },
        });
      }
      throw invalid();
    }
    if (session.expiresAt <= new Date() || session.user.status !== 'active' || session.user.deletedAt) {
      throw invalid();
    }

    // Claim the old token atomically so two concurrent refreshes can't both succeed.
    const claimed = await this.prisma.session.updateMany({
      where: { id: session.id, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: 'rotated', lastUsedAt: new Date() },
    });
    if (claimed.count !== 1) throw invalid();

    const issued = await this.issue(session.user, session.familyId, session.absoluteExpiresAt, meta);
    return { ...issued, userId: session.userId };
  }

  async revokeSession(sessionId: string, reason: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
    await this.markRevoked([sessionId]);
  }

  async revokeFamily(familyId: string, reason: string): Promise<void> {
    const live = await this.prisma.session.findMany({ where: { familyId }, select: { id: true } });
    await this.prisma.session.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
    await this.markRevoked(live.map((s) => s.id));
  }

  /** Ends every session of a user, optionally keeping one (e.g. after a password change). */
  async revokeAllForUser(userId: string, reason: string, exceptSessionId?: string): Promise<number> {
    const live = await this.prisma.session.findMany({
      where: { userId, revokedAt: null, ...(exceptSessionId ? { NOT: { id: exceptSessionId } } : {}) },
      select: { id: true },
    });
    if (!live.length) return 0;
    await this.prisma.session.updateMany({
      where: { id: { in: live.map((s) => s.id) } },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
    await this.markRevoked(live.map((s) => s.id));
    return live.length;
  }

  /** Access tokens live for ACCESS_TOKEN_TTL_SECONDS, so the deny-list entry only needs that long. */
  private async markRevoked(sessionIds: string[]): Promise<void> {
    if (!sessionIds.length) return;
    const ttl = getEnv().ACCESS_TOKEN_TTL_SECONDS + 60;
    const pipeline = this.redis.pipeline();
    for (const sid of sessionIds) pipeline.set(revokedKey(sid), '1', 'EX', ttl);
    await pipeline.exec();
  }
}
