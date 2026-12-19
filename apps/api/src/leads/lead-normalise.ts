import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';
import { getDomain, parse } from 'tldts';
import { sha256Hex } from '../common/crypto/field-crypto';

/**
 * Normalisation and de-duplication for company leads. Used by the extractor
 * ingest, CSV import and inline edits, so all three produce the same
 * dedupe_hash. (The extractor normalises in Python too; the API normalises
 * again so the hash has one implementation.)
 */

const LEGAL_SUFFIXES = [
  'private limited',
  'pvt ltd',
  'pvt limited',
  'pvt',
  'limited',
  'ltd',
  'llc',
  'inc',
  'incorporated',
  'corp',
  'corporation',
  'co',
  'company',
  'gmbh',
  'plc',
  'llp',
  'smc',
];
const SUFFIX_RE = new RegExp(`(?:\\s+(?:${LEGAL_SUFFIXES.map((s) => s.replace(/ /g, '\\s+')).join('|')}))+$`);

/** Lowercase, no accents or punctuation, single spaces, legal suffixes removed. */
export function normaliseName(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const stripped = base.replace(SUFFIX_RE, '').trim();
  return stripped || base;
}

/**
 * Registrable domain (`www.shop.example.co.uk` → `example.co.uk`). Hosts on
 * suffixes outside the public list (e.g. `.test`, `.local`) keep their full
 * host name without `www.`. Returns null for IPs and junk.
 */
export function normaliseDomain(input: string | null | undefined): string | null {
  if (!input) return null;
  let raw = input.trim().toLowerCase();
  if (!raw) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(raw)) raw = `http://${raw}`;
  let host: string;
  try {
    host = new URL(raw).hostname.replace(/\.$/, '');
  } catch {
    return null;
  }
  const info = parse(host);
  if (info.isIp || !host.includes('.')) return null;
  const registrable = getDomain(host, { allowPrivateDomains: false });
  if (registrable && info.isIcann) return registrable;
  return host.replace(/^www\./, '');
}

/** Absolute http(s) URL, or null. Bare hosts get `https://`. */
export function normaliseWebsite(input: string | null | undefined): string | null {
  if (!input) return null;
  let raw = input.trim();
  if (!raw) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    if (!/^https?:\/\//i.test(raw)) return null;
  } else {
    raw = `https://${raw}`;
  }
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** E.164 (`+922134567890`) or null when the number isn't valid. */
export function normalisePhone(input: string | null | undefined, defaultCountry?: string | null): string | null {
  if (!input) return null;
  const parsed = parsePhoneNumberFromString(input.trim(), (defaultCountry?.toUpperCase() as CountryCode) || undefined);
  return parsed?.isValid() ? parsed.number : null;
}

const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Trimmed, lowercased, syntax-checked email, or null. (MX is checked by the extractor.) */
export function normaliseEmail(input: string | null | undefined): string | null {
  if (!input) return null;
  const email = input.trim().toLowerCase().replace(/^mailto:/, '');
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
}

/** Prefers an address on the company's own domain. */
export function pickEmail(emails: string[], domain: string | null): string | null {
  const valid = emails.map((e) => normaliseEmail(e)).filter((e): e is string => !!e);
  if (!valid.length) return null;
  if (domain) {
    const own = valid.find((e) => e.endsWith(`@${domain}`) || e.endsWith(`.${domain}`));
    if (own) return own;
  }
  return valid[0]!;
}

export interface DedupeInput {
  domain: string | null;
  normalizedName: string;
  phoneE164: string | null;
  city: string | null;
}

/**
 * The brief's rule: hash of the normalised domain, or of normalised name +
 * E.164 phone + city when there is no domain.
 */
export function dedupeHash(input: DedupeInput): string {
  if (input.domain) return sha256Hex(`domain:${input.domain}`);
  const city = (input.city ?? '').trim().toLowerCase();
  return sha256Hex(`npc:${input.normalizedName}|${input.phoneE164 ?? ''}|${city}`);
}

/** Fields a crawl or import may fill or refresh on an existing lead. */
export const MERGEABLE_FIELDS = ['name', 'website', 'email', 'phoneE164', 'city', 'country'] as const;
export type MergeableField = (typeof MERGEABLE_FIELDS)[number];
export type MergeValues = Partial<Record<MergeableField, string | null>>;

/**
 * "Most recent non-empty value wins": every non-empty incoming value replaces
 * the stored one, except fields an admin edited by hand. Returns only the
 * fields that change.
 */
export function mergeLead(existing: MergeValues, incoming: MergeValues, editedFields: readonly string[]): MergeValues {
  const changes: MergeValues = {};
  for (const field of MERGEABLE_FIELDS) {
    const next = incoming[field];
    if (next === undefined || next === null || next === '') continue;
    if (editedFields.includes(field)) continue;
    if (existing[field] !== next) changes[field] = next;
  }
  return changes;
}
