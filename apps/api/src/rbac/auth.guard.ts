import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { COOKIES } from '@leadpilot/shared';
import { RequestContext } from '../common/context/request-context';
import { TokenService } from '../auth/token.service';
import { assertCsrf } from '../auth/csrf';
import { ALLOW_PASSWORD_CHANGE_PENDING, AuthedRequest, IS_PUBLIC } from './decorators';

/**
 * Global guard #1: authenticates every non-@Public route.
 * Accepts `Authorization: Bearer` (API clients) or the access cookie (web
 * console). Cookie requests that change state must pass the CSRF check.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization;
    let token: string | undefined;
    let via: 'cookie' | 'bearer' = 'bearer';
    if (header?.startsWith('Bearer ')) {
      token = header.slice(7).trim();
    } else {
      token = (req.cookies as Record<string, string> | undefined)?.[COOKIES.access];
      via = 'cookie';
    }
    if (!token) throw new UnauthorizedException({ code: 'NOT_AUTHENTICATED', message: 'Not signed in' });

    const claims = await this.tokens.verifyAccess(token);
    if (via === 'cookie') assertCsrf(req);

    req.user = { id: claims.sub, sessionId: claims.sid, roleId: claims.rid, roleSlug: claims.rsl, via };
    RequestContext.setActor('user', claims.sub);

    if (claims.pwc && !this.reflector.getAllAndOverride<boolean>(ALLOW_PASSWORD_CHANGE_PENDING, targets)) {
      throw new ForbiddenException({
        code: 'PASSWORD_CHANGE_REQUIRED',
        message: 'Change your temporary password to continue',
      });
    }
    return true;
  }
}
