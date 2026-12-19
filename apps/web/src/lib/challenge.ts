'use client';

/**
 * The short-lived challenge token between the password and 2FA steps.
 * Kept in sessionStorage (tab-scoped, gone on close), never in the URL.
 */
const KEY = 'lp_challenge';

export const challenge = {
  set(token: string, next?: string) {
    sessionStorage.setItem(KEY, JSON.stringify({ token, next }));
  },
  get(): { token: string; next?: string } | null {
    try {
      return JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
    } catch {
      return null;
    }
  },
  clear() {
    sessionStorage.removeItem(KEY);
  },
};

/** Only same-site relative paths, to avoid open redirects. */
export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard';
}
