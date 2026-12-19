import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ALL_PERMISSIONS, createRoleSchema, RoleMatrix, updateRoleSchema } from '@leadpilot/shared';
import type { z } from 'zod';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { PermissionCacheService } from '../rbac/permission-cache.service';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../rbac/decorators';

const SUPER_ADMIN = 'super_admin';
const KNOWN = new Set<string>(ALL_PERMISSIONS);

@Injectable()
export class RolesService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly cache: PermissionCacheService,
    private readonly audit: AuditService,
  ) {}

  async list() {
    const roles = await this.prisma.role.findMany({
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
      include: { _count: { select: { users: { where: { deletedAt: null } } } } },
    });
    return roles.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      description: r.description,
      isSystem: r.isSystem,
      dataScope: r.dataScope,
      userCount: r._count.users,
    }));
  }

  async permissions() {
    return this.prisma.permission.findMany({ orderBy: [{ resource: 'asc' }, { action: 'asc' }] });
  }

  async matrix(): Promise<RoleMatrix> {
    const [permissions, roles] = await Promise.all([
      this.permissions(),
      this.prisma.role.findMany({
        orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
        include: { permissions: { select: { permission: { select: { key: true } } } } },
      }),
    ]);
    return {
      permissions: permissions.map((p) => ({ key: p.key, resource: p.resource, action: p.action, description: p.description })),
      roles: roles.map((r) => ({
        id: r.id,
        name: r.name,
        slug: r.slug,
        isSystem: r.isSystem,
        permissions: r.permissions.map((rp) => rp.permission.key).sort(),
      })),
    };
  }

  async create(input: z.infer<typeof createRoleSchema>) {
    this.assertKnown(input.permissions);
    if (await this.prisma.role.findFirst({ where: { OR: [{ slug: input.slug }, { name: input.name }] } })) {
      throw new ConflictException({ code: 'ROLE_EXISTS', message: 'A role with this name or slug already exists' });
    }
    const perms = await this.prisma.permission.findMany({ where: { key: { in: input.permissions } } });
    const role = await this.prisma.role.create({
      data: {
        name: input.name,
        slug: input.slug,
        description: input.description,
        dataScope: input.dataScope,
        permissions: { create: perms.map((p) => ({ permissionId: p.id })) },
      },
    });
    return role;
  }

  async update(id: string, input: z.infer<typeof updateRoleSchema>) {
    const role = await this.find(id);
    if (role.slug === SUPER_ADMIN && input.dataScope && input.dataScope !== 'all') {
      throw new ForbiddenException({ code: 'SUPER_ADMIN_SCOPE', message: 'Super Admin must keep full data scope' });
    }
    return this.prisma.role.update({ where: { id }, data: input });
  }

  async remove(id: string) {
    const role = await this.find(id);
    if (role.isSystem) throw new ForbiddenException({ code: 'SYSTEM_ROLE', message: 'System roles cannot be deleted' });
    const users = await this.prisma.user.count({ where: { roleId: id, deletedAt: null } });
    if (users) throw new ConflictException({ code: 'ROLE_IN_USE', message: `Move the ${users} user(s) with this role first` });
    await this.prisma.role.delete({ where: { id } });
    await this.cache.bust(id);
  }

  async setPermissions(actor: AuthUser, id: string, keys: string[]) {
    const role = await this.find(id);
    this.assertKnown(keys);
    if (role.slug === SUPER_ADMIN) {
      throw new ForbiddenException({ code: 'SUPER_ADMIN_PERMISSIONS', message: 'Super Admin always has every permission' });
    }
    // Guard against locking yourself out of the matrix.
    if (role.id === actor.roleId && !keys.includes('roles:manage')) {
      throw new ForbiddenException({ code: 'SELF_LOCKOUT', message: 'You cannot remove roles:manage from your own role' });
    }

    const before = (await this.cache.forRole(id)).slice();
    const perms = await this.prisma.permission.findMany({ where: { key: { in: keys } } });
    await this.prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId: id } });
      if (perms.length) await tx.rolePermission.createMany({ data: perms.map((p) => ({ roleId: id, permissionId: p.id })) });
    });
    await this.cache.bust(id);
    const after = perms.map((p) => p.key).sort();
    await this.audit.record({ action: 'permissions_set', entity: 'Role', entityId: id, before: { permissions: before }, after: { permissions: after } });
    return { id, permissions: after };
  }

  private async find(id: string) {
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role) throw new NotFoundException({ code: 'ROLE_NOT_FOUND', message: 'Role not found' });
    return role;
  }

  private assertKnown(keys: string[]): void {
    const unknown = keys.filter((k) => !KNOWN.has(k));
    if (unknown.length) throw new BadRequestException({ code: 'UNKNOWN_PERMISSION', message: 'Unknown permissions', unknown });
  }
}
