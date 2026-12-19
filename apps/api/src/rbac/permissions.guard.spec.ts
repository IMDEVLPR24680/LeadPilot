import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { PermissionsGuard } from './permissions.guard';
import { IS_PUBLIC, PERMISSIONS_KEY } from './decorators';
import type { PermissionCacheService } from './permission-cache.service';

function ctx(meta: Record<string, unknown>, roleId = 'r1'): { context: ExecutionContext; reflector: Reflector } {
  const handler = () => undefined;
  const reflector = new Reflector();
  jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) => meta[key as string]);
  const context = {
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({ user: { id: 'u1', roleId } }) }),
  } as unknown as ExecutionContext;
  return { context, reflector };
}

const cache = (perms: string[]) => ({ forRole: jest.fn().mockResolvedValue(perms) }) as unknown as PermissionCacheService;

describe('PermissionsGuard', () => {
  it('allows public routes without checking', async () => {
    const { context, reflector } = ctx({ [IS_PUBLIC]: true });
    const c = cache([]);
    await expect(new PermissionsGuard(reflector, c).canActivate(context)).resolves.toBe(true);
    expect(c.forRole).not.toHaveBeenCalled();
  });

  it('allows routes with no permission requirement', async () => {
    const { context, reflector } = ctx({});
    await expect(new PermissionsGuard(reflector, cache([])).canActivate(context)).resolves.toBe(true);
  });

  it('allows when every permission is granted', async () => {
    const { context, reflector } = ctx({ [PERMISSIONS_KEY]: ['users:read', 'users:update'] });
    await expect(
      new PermissionsGuard(reflector, cache(['users:read', 'users:update', 'roles:read'])).canActivate(context),
    ).resolves.toBe(true);
  });

  it('forbids when any permission is missing', async () => {
    const { context, reflector } = ctx({ [PERMISSIONS_KEY]: ['users:read', 'users:delete'] });
    await expect(new PermissionsGuard(reflector, cache(['users:read'])).canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
