import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { API_PREFIX } from '@leadpilot/shared';
import { getEnv } from '../config/env';

/** Opaque, unguessable id for a recipient: tracking, unsubscribe and reply-to addresses. */
export function newTrackingToken(): string {
  return randomBytes(18).toString('base64url');
}

/** Tokens are 24 url-safe characters; anything else is rejected before a database lookup. */
export function isTrackingToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{24}$/.test(value);
}

function sign(token: string, url: string): string {
  return createHmac('sha256', getEnv().TRACKING_SECRET).update(`${token}\n${url}`).digest('base64url').slice(0, 32);
}

const publicBase = () => `${getEnv().PUBLIC_BASE_URL.replace(/\/$/, '')}${API_PREFIX}/public`;

export function clickUrl(token: string, url: string): string {
  return `${publicBase()}/t/c/${token}?u=${encodeURIComponent(url)}&s=${sign(token, url)}`;
}

/** Returns the destination when the signature matches and it's an http(s) URL; otherwise null (no open redirect). */
export function verifyClick(token: string, url: string | undefined, signature: string | undefined): string | null {
  if (!url || !signature) return null;
  const expected = Buffer.from(sign(token, url));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function openPixelUrl(token: string): string {
  return `${publicBase()}/t/o/${token}.gif`;
}

/** The page a person sees (web console, public route). */
export function unsubscribePageUrl(token: string): string {
  return `${getEnv().PUBLIC_BASE_URL.replace(/\/$/, '')}/u/${token}`;
}

/** RFC 8058 one-click endpoint (List-Unsubscribe-Post). */
export function oneClickUnsubscribeUrl(token: string): string {
  return `${publicBase()}/u/${token}`;
}

export function replyAddress(token: string, replyDomain: string): string {
  return `reply+${token}@${replyDomain}`;
}

/** reply+<token>@… → token */
export function tokenFromReplyAddress(address: string): string | null {
  const m = /reply\+([A-Za-z0-9_-]{24})@/i.exec(address);
  return m ? m[1]! : null;
}

export const TRANSPARENT_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  return `${local!.slice(0, 1)}***@${domain}`;
}

export function maskPhone(phone: string): string {
  return phone.length > 6 ? `${phone.slice(0, 4)}****${phone.slice(-3)}` : '****';
}

export function whatsappLink(e164: string | null | undefined): string | null {
  return e164 ? `https://wa.me/${e164.replace(/^\+/, '')}` : null;
}
