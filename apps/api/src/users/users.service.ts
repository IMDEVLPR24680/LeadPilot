import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CreateUserInput, Paginated, UpdateUserInput, UserListItem } from '@leadpilot/shared';
import { listUsersQuerySchema } from '@leadpilot/shared';
import type { z } from 'zod';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { PasswordService } from '../auth/password.service';
import { TokenService } from '../auth/token.service';
import { SecuritySettingsService } from '../security/security-settings.service';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../rbac/decorators';

const SUPER_ADMIN = 'super_admin';

const userInclude = {
  role: { select: { id: true, name: true, slug: true } },
  groups: { select: { group: { select: { id: true, name: true } } } },
} satisfies Prisma.UserInclude;

type UserRow = Prisma.UserGetPayload<{ include: typeof userInclude }>;

function toItem(u: UserRow): UserListItem {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    status: u.status,
    role: u.role,
    groups: u.groups.map((g) => g.group),
    twofaEnabled: u.twofaEnabled,
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
    createdAt: u.createdAt.toISOString(),
  };
}

@Injectable()
export class UsersService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly crypto: FieldCrypto,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly settings: SecuritySettingsService,
    private readonly audit: AuditService,
  ) {}

  async list(q: z.infer<typeof listUsersQuerySchema>): Promise<Paginated<UserListItem>> {
    const search = q.search?.trim();
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      ...(q.roleId ? { roleId: q.roleId } : {}),
      ...(q.status ? { status: q.status } : {}),
      // Emails are encrypted, so an email search is an exact blind-index match.
      ...(search
        ? search.includes('@')
          ? { emailHash: this.crypto.blindIndex(search) }
          : { name: { contains: search, mode: 'insensitive' as const } }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        include: userInclude,
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
    ]);
    return { items: rows.map(toItem), total, page: q.page, pageSize: q.pageSize };
  }

  async get(id: string): Promise<UserListItem> {
    const u = await this.prisma.user.findFirst({ where: { id, deletedAt: null }, include: userInclude });
    if (!u) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    return toItem(u);
  }

  async create(actor: AuthUser, input: CreateUserInput): Promise<UserListItem> {
    const role = await this.getRole(input.roleId);
    this.assertCanAssignRole(actor, role.slug);
    const emailHash = this.crypto.blindIndex(input.email);
    if (await this.prisma.user.findUnique({ where: { emailHash } })) {
      throw new ConflictException({ code: 'EMAIL_TAKEN', message: 'A user with this email already exists' });
    }
    await this.passwords.assertAcceptable(null, input.temporaryPassword, await this.settings.get(), input);
    const user = await this.prisma.user.create({
      data: {
        email: input.email,
        emailHash,
        name: input.name,
        roleId: role.id,
        passwordHash: await this.passwords.hash(input.temporaryPassword),
        mustChangePassword: true,
        groups: { create: input.groupIds.map((groupId) => ({ groupId })) },
      },
      include: userInclude,
    });
    return toItem(user);
  }

  async update(actor: AuthUser, id: string, input: UpdateUserInput): Promise<UserListItem> {
    const current = await this.prisma.user.findFirst({ where: { id, deletedAt: null }, include: { role: true } });
    if (!current) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });

    let roleChanged = false;
    if (input.roleId && input.roleId !== current.roleId) {
      const role = await this.getRole(input.roleId);
      this.assertCanManageTarget(actor, current.role.slug);
      this.assertCanAssignRole(actor, role.slug);
      if (actor.id === id) throw new ForbiddenException({ code: 'SELF_ROLE_CHANGE', message: 'You cannot change your own role' });
      if (current.role.slug === SUPER_ADMIN) await this.assertNotLastSuperAdmin(id);
      roleChanged = true;
    }

    const user = await this.prisma.$transaction(async (tx) => {
      if (input.groupIds) {
        await tx.userGroup.deleteMany({ where: { userId: id } });
        if (input.groupIds.length) {
          await tx.userGroup.createMany({ data: input.groupIds.map((groupId) => ({ userId: id, groupId })) });
        }
      }
      return tx.user.update({
        where: { id },
        data: { ...(input.name ? { name: input.name } : {}), ...(input.roleId ? { roleId: input.roleId } : {}) },
        include: userInclude,
      });
    });
    // Access tokens carry the role, so end the user's sessions when it changes.
    if (roleChanged) await this.tokens.revokeAllForUser(id, 'role_changed');
    return toItem(user);
  }

  async setStatus(actor: AuthUser, id: string, status: 'active' | 'disabled'): Promise<UserListItem> {
    const current = await this.prisma.user.findFirst({ where: { id, deletedAt: null }, include: { role: true } });
    if (!current) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    if (actor.id === id) throw new ForbiddenException({ code: 'SELF_DISABLE', message: 'You cannot disable yourself' });
    this.assertCanManageTarget(actor, current.role.slug);
    if (status === 'disabled' && current.role.slug === SUPER_ADMIN) await this.assertNotLastSuperAdmin(id);
    const user = await this.prisma.user.update({
      where: { id },
      data: { status, ...(status === 'active' ? { failedLoginCount: 0, lockedUntil: null } : {}) },
      include: userInclude,
    });
    if (status === 'disabled') await this.tokens.revokeAllForUser(id, 'user_disabled');
    return toItem(user);
  }

  async resetPassword(actor: AuthUser, id: string, temporaryPassword: string): Promise<void> {
    const current = await this.prisma.user.findFirst({ where: { id, deletedAt: null }, include: { role: true } });
    if (!current) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    this.assertCanManageTarget(actor, current.role.slug);
    await this.passwords.assertAcceptable(id, temporaryPassword, await this.settings.get(), current);
    await this.prisma.passwordHistory.create({ data: { userId: id, passwordHash: current.passwordHash } });
    await this.prisma.user.update({
      where: { id },
      data: {
        passwordHash: await this.passwords.hash(temporaryPassword),
        mustChangePassword: true,
        passwordChangedAt: new Date(),
        failedLoginCount: 0,
        lockedUntil: null,
      },
    });
    await this.tokens.revokeAllForUser(id, 'admin');
    await this.audit.record({ action: 'password_reset_by_admin', entity: 'User', entityId: id });
  }

  async reset2fa(actor: AuthUser, id: string): Promise<void> {
    const current = await this.prisma.user.findFirst({ where: { id, deletedAt: null }, include: { role: true } });
    if (!current) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    this.assertCanManageTarget(actor, current.role.slug);
    await this.prisma.twofaSecret.deleteMany({ where: { userId: id } });
    await this.prisma.user.update({ where: { id }, data: { twofaEnabled: false } });
    await this.tokens.revokeAllForUser(id, 'admin');
    await this.audit.record({ action: '2fa_reset_by_admin', entity: 'User', entityId: id });
  }

  async remove(actor: AuthUser, id: string): Promise<void> {
    const current = await this.prisma.user.findFirst({ where: { id, deletedAt: null }, include: { role: true } });
    if (!current) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    if (actor.id === id) throw new ForbiddenException({ code: 'SELF_DELETE', message: 'You cannot delete yourself' });
    this.assertCanManageTarget(actor, current.role.slug);
    if (current.role.slug === SUPER_ADMIN) await this.assertNotLastSuperAdmin(id);
    // Soft delete. The email hash is released so the address can be reused.
    await this.prisma.user.update({
      where: { id },
      data: { deletedAt: new Date(), status: 'disabled', emailHash: `deleted:${id}` },
    });
    await this.tokens.revokeAllForUser(id, 'user_deleted');
  }

  // ── Rules ─────────────────────────────────────────────────────────────────

  private async getRole(roleId: string) {
    const role = await this.prisma.role.findUnique({ where: { id: roleId } });
    if (!role) throw new BadRequestException({ code: 'ROLE_NOT_FOUND', message: 'Role not found' });
    return role;
  }

  /** Only a Super Admin can grant the Super Admin role. */
  private assertCanAssignRole(actor: AuthUser, roleSlug: string): void {
    if (roleSlug === SUPER_ADMIN && actor.roleSlug !== SUPER_ADMIN) {
      throw new ForbiddenException({ code: 'SUPER_ADMIN_ONLY', message: 'Only a Super Admin can assign that role' });
    }
  }

  /** Only a Super Admin can change, disable or delete another Super Admin. */
  private assertCanManageTarget(actor: AuthUser, targetRoleSlug: string): void {
    if (targetRoleSlug === SUPER_ADMIN && actor.roleSlug !== SUPER_ADMIN) {
      throw new ForbiddenException({ code: 'SUPER_ADMIN_ONLY', message: 'Only a Super Admin can change a Super Admin' });
    }
  }

  private async assertNotLastSuperAdmin(excludingUserId: string): Promise<void> {
    const others = await this.prisma.user.count({
      where: { role: { slug: SUPER_ADMIN }, status: 'active', deletedAt: null, NOT: { id: excludingUserId } },
    });
    if (others === 0) {
      throw new ForbiddenException({ code: 'LAST_SUPER_ADMIN', message: 'At least one active Super Admin must remain' });
    }
  }
}
