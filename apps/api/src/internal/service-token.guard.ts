import { applyDecorators, CanActivate, ExecutionContext, Injectable, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request } from 'express';
import { getEnv } from '../config/env';
import { safeEqual } from '../common/crypto/field-crypto';
import { RequestContext } from '../common/context/request-context';
import { Public } from '../rbac/decorators';

export const SERVICE_TOKEN_HEADER = 'x-service-token';

/**
 * Service-to-service calls (extractor → API). The routes live outside the
 * `/api/v1` prefix, so the web proxy and the public load balancer never
 * forward to them, and they need the shared INTERNAL_SERVICE_TOKEN.
 */
@Injectable()
export class ServiceTokenGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const given = req.headers[SERVICE_TOKEN_HEADER];
    if (typeof given !== 'string' || !safeEqual(given, getEnv().INTERNAL_SERVICE_TOKEN)) {
      throw new UnauthorizedException({ code: 'SERVICE_TOKEN_INVALID', message: 'Service token missing or wrong' });
    }
    RequestContext.setActor('system', 'extractor');
    return true;
  }
}

/** Marks a controller as internal: no user session, service token required, not in Swagger. */
export const InternalOnly = () => applyDecorators(Public(), UseGuards(ServiceTokenGuard), ApiExcludeController());
