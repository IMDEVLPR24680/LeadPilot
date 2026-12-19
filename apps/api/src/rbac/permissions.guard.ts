import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { PermissionKey } from '@leadpilot/shared';
import { AuthedRequest, IS_PUBLIC, PERMISSIONS_KEY } from './decorators';
import { PermissionCacheService } from './permission-cache.service';

/** Global guard #2: enforces @RequirePermissions using the caller's role. */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly cache: PermissionCacheService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const required = this.reflector.getAllAndOverride<PermissionKey[] | undefined>(PERMISSIONS_KEY, targets);
    if (!required?.length) return true;

    const { user } = context.switchToHttp().getRequest<AuthedRequest>();
    const granted = await this.cache.forRole(user.roleId);
    const missing = required.filter((p) => !granted.includes(p));
    if (missing.length) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to do this', missing });
    }
    return true;
  }
}
