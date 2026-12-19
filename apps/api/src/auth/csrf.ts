import { ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { COOKIES, CSRF_HEADER } from '@leadpilot/shared';
import { safeEqual } from '../common/crypto/field-crypto';

export const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Double-submit check for cookie-authenticated, state-changing requests. */
export function assertCsrf(req: Request): void {
  if (SAFE_METHODS.has(req.method)) return;
  const cookie = (req.cookies as Record<string, string> | undefined)?.[COOKIES.csrf];
  const header = req.headers[CSRF_HEADER];
  if (!cookie || typeof header !== 'string' || !safeEqual(cookie, header)) {
    throw new ForbiddenException({ code: 'CSRF_FAILED', message: 'Missing or invalid CSRF token' });
  }
}
