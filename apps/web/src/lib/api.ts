'use client';

import { API_PREFIX, COOKIES, CSRF_HEADER } from '@leadpilot/shared';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly errors?: { path: string; message: string }[],
  ) {
    super(message);
  }
}

function readCookie(name: string): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const match = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : undefined;
}

let refreshing: Promise<boolean> | null = null;

/** One refresh at a time, shared by every request that hit a 401 together. */
function refreshOnce(): Promise<boolean> {
  refreshing ??= fetch(`${API_PREFIX}/auth/refresh`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { [CSRF_HEADER]: readCookie(COOKIES.csrf) ?? '' },
  })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      setTimeout(() => (refreshing = null), 0);
    });
  return refreshing;
}

const NO_REFRESH = ['/auth/login', '/auth/refresh', '/auth/2fa/verify', '/auth/2fa/forced-setup', '/auth/2fa/forced-enable'];

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}, retry = true): Promise<T> {
  const headers = new Headers(init.headers);
  const method = (init.method ?? 'GET').toUpperCase();
  if (init.json !== undefined) headers.set('content-type', 'application/json');
  if (!['GET', 'HEAD'].includes(method)) headers.set(CSRF_HEADER, readCookie(COOKIES.csrf) ?? '');

  const res = await fetch(`${API_PREFIX}${path}`, {
    ...init,
    method,
    headers,
    credentials: 'same-origin',
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });

  if (res.status === 401 && retry && !NO_REFRESH.includes(path)) {
    if (await refreshOnce()) return api<T>(path, init, false);
    if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
      window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname)}`);
    }
  }

  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (body?.code === 'PASSWORD_CHANGE_REQUIRED' && typeof window !== 'undefined' && window.location.pathname !== '/change-password') {
      window.location.assign('/change-password');
    }
    throw new ApiError(res.status, body?.code ?? 'ERROR', body?.message ?? res.statusText, body?.errors);
  }
  return body as T;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.errors?.length) return err.errors.map((e) => e.message).join(' · ');
    return err.message;
  }
  return 'Something went wrong. Try again.';
}
