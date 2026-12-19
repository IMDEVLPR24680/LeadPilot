import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { securitySettingsSchema, SessionItem, SYSTEM_ROLES } from '@leadpilot/shared';
import type { z } from 'zod';
import { ZodPipe } from '../common/zod/zod.pipe';
import { ApiZodBody } from '../common/zod/zod-swagger';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { AuthUser, CurrentUser, RequirePermissions } from '../rbac/decorators';
import { PermissionCacheService } from '../rbac/permission-cache.service';
import { TokenService } from '../auth/token.service';
import { AuditService } from '../audit/audit.service';
import { SecuritySettingsService } from './security-settings.service';

@ApiTags('security')
@Controller()
export class SecurityController {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly tokens: TokenService,
    private readonly settings: SecuritySettingsService,
    private readonly perms: PermissionCacheService,
    private readonly audit: AuditService,
  ) {}

  // ── Sessions ──────────────────────────────────────────────────────────────

  @Get('sessions')
  async mine(@CurrentUser() user: AuthUser): Promise<SessionItem[]> {
    const rows = await this.prisma.session.findMany({
      where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
    });
    return rows.map((s) => this.toItem(s, user.sessionId));
  }

  @Get('sessions/all')
  @RequirePermissions('security:read')
  async all(@CurrentUser() user: AuthUser): Promise<SessionItem[]> {
    const rows = await this.prisma.session.findMany({
      where: { revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
      take: 500,
      include: { user: { select: { name: true } } },
    });
    return rows.map((s) => ({ ...this.toItem(s, user.sessionId), userName: s.user.name }));
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  async revoke(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    const session = await this.prisma.session.findUnique({ where: { id } });
    if (!session || session.revokedAt) throw new NotFoundException({ code: 'SESSION_NOT_FOUND', message: 'Session not found' });
    if (session.userId !== user.id) {
      const granted = await this.perms.forRole(user.roleId);
      if (!granted.includes('security:manage')) {
        throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You can only end your own sessions' });
      }
    }
    await this.tokens.revokeFamily(session.familyId, session.userId === user.id ? 'logout' : 'admin');
    await this.audit.record({ action: 'session_revoked', entity: 'Session', entityId: id, after: { userId: session.userId } });
  }

  private toItem(
    s: { id: string; userId: string; ip: string | null; userAgent: string | null; createdAt: Date; lastUsedAt: Date; expiresAt: Date },
    currentSessionId: string,
  ): SessionItem {
    return {
      id: s.id,
      userId: s.userId,
      ip: s.ip,
      userAgent: s.userAgent,
      createdAt: s.createdAt.toISOString(),
      lastUsedAt: s.lastUsedAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      current: s.id === currentSessionId,
    };
  }

  // ── Settings ──────────────────────────────────────────────────────────────

  @Get('security/settings')
  @RequirePermissions('security:read')
  getSettings() {
    return this.settings.get();
  }

  @Put('security/settings')
  @RequirePermissions('security:manage')
  @ApiZodBody(securitySettingsSchema)
  async putSettings(@Body(new ZodPipe(securitySettingsSchema)) body: z.infer<typeof securitySettingsSchema>) {
    const roleSlugs = new Set<string>([...SYSTEM_ROLES, ...(await this.prisma.role.findMany({ select: { slug: true } })).map((r) => r.slug)]);
    const unknown = body.require2faRoles.filter((r) => !roleSlugs.has(r));
    if (unknown.length) throw new NotFoundException({ code: 'UNKNOWN_ROLE', message: `Unknown roles: ${unknown.join(', ')}` });
    if (!body.require2faRoles.includes('super_admin')) {
      throw new ForbiddenException({ code: 'SUPER_ADMIN_2FA', message: 'Super Admin must always require 2FA' });
    }
    return this.settings.update(body);
  }
}
