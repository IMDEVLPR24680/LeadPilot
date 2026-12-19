import type { CookieOptions, Response } from 'express';
import { API_PREFIX, COOKIES } from '@leadpilot/shared';
import { getEnv } from '../config/env';
import { randomToken } from '../common/crypto/field-crypto';

const REFRESH_PATH = `${API_PREFIX}/auth`;

function base(): CookieOptions {
  const env = getEnv();
  return { secure: env.COOKIE_SECURE, sameSite: 'strict', domain: env.COOKIE_DOMAIN };
}

export function setAuthCookies(res: Response, tokens: { accessToken: string; refreshToken: string; refreshExpiresAt: Date }): void {
  const env = getEnv();
  res.cookie(COOKIES.access, tokens.accessToken, {
    ...base(),
    httpOnly: true,
    path: '/',
    maxAge: env.ACCESS_TOKEN_TTL_SECONDS * 1000,
  });
  res.cookie(COOKIES.refresh, tokens.refreshToken, {
    ...base(),
    httpOnly: true,
    path: REFRESH_PATH,
    expires: tokens.refreshExpiresAt,
  });
  // Double-submit CSRF token: readable by the web app, echoed in X-CSRF-Token.
  res.cookie(COOKIES.csrf, randomToken(24), {
    ...base(),
    httpOnly: false,
    path: '/',
    expires: tokens.refreshExpiresAt,
  });
}

export function clearAuthCookies(res: Response): void {
  res.clearCookie(COOKIES.access, { ...base(), path: '/' });
  res.clearCookie(COOKIES.refresh, { ...base(), path: REFRESH_PATH });
  res.clearCookie(COOKIES.csrf, { ...base(), path: '/' });
}
