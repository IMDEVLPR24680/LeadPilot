import { NextResponse, type NextRequest } from 'next/server';
import { COOKIES } from '@leadpilot/shared';

// /u: the unsubscribe page linked from every email.
const PUBLIC = ['/login', '/2fa', '/u'];

/**
 * Coarse gate only: sends visitors without a session cookie to /login.
 * Real authorisation happens in the API on every request.
 */
export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return NextResponse.next();

  if (!req.cookies.has(COOKIES.csrf)) {
    const url = req.nextUrl.clone();
    url.pathname = '/login';
    url.search = pathname !== '/' ? `?next=${encodeURIComponent(pathname)}` : '';
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  // Skip the API proxy, Next internals and static files.
  matcher: ['/((?!api/|_next/|favicon.ico|.*\\.(?:png|svg|ico|jpg|webp)$).*)'],
};
