import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { PermissionKey } from '@leadpilot/shared';
import type { Request } from 'express';

export const IS_PUBLIC = 'lp:isPublic';
export const PERMISSIONS_KEY = 'lp:permissions';
export const ALLOW_PASSWORD_CHANGE_PENDING = 'lp:allowPwcPending';

/** No authentication required. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Every listed permission is required. */
export const RequirePermissions = (...permissions: PermissionKey[]) => SetMetadata(PERMISSIONS_KEY, permissions);

/** Reachable while the user still has to change a temporary password. */
export const AllowPendingPasswordChange = () => SetMetadata(ALLOW_PASSWORD_CHANGE_PENDING, true);

export interface AuthUser {
  id: string;
  sessionId: string;
  roleId: string;
  roleSlug: string;
  /** How the access token arrived. Cookie requests are CSRF-checked. */
  via: 'cookie' | 'bearer';
}

export type AuthedRequest = Request & { user: AuthUser };

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest<AuthedRequest>().user;
});
