import { createVerify } from 'node:crypto';

export interface SnsMessage {
  Type: 'Notification' | 'SubscriptionConfirmation' | 'UnsubscribeConfirmation';
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  Token?: string;
  SubscribeURL?: string;
}

/** Only Amazon's own SNS hosts may serve the signing certificate or the subscribe link. */
export function isAmazonSnsUrl(url: string | undefined, pathSuffix?: string): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(u.hostname) && (!pathSuffix || u.pathname.endsWith(pathSuffix));
  } catch {
    return false;
  }
}

/** The exact string SNS signs (field order matters). */
export function snsStringToSign(m: SnsMessage): string {
  const keys =
    m.Type === 'Notification'
      ? ['Message', 'MessageId', ...(m.Subject !== undefined ? ['Subject'] : []), 'Timestamp', 'TopicArn', 'Type']
      : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  return keys.map((k) => `${k}\n${(m as unknown as Record<string, string>)[k]}\n`).join('');
}

export type CertFetcher = (url: string) => Promise<string>;

const defaultFetcher: CertFetcher = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`certificate fetch failed: ${res.status}`);
  return res.text();
};

/** Verifies SNS message signatures; certificates are cached per URL. */
export class SnsVerifier {
  private readonly certs = new Map<string, Promise<string>>();
  constructor(private readonly fetchCert: CertFetcher = defaultFetcher) {}

  async verify(body: unknown): Promise<SnsMessage | null> {
    const m = body as SnsMessage;
    if (!m || typeof m !== 'object' || typeof m.Signature !== 'string' || typeof m.Type !== 'string') return null;
    if (!['Notification', 'SubscriptionConfirmation', 'UnsubscribeConfirmation'].includes(m.Type)) return null;
    if (!isAmazonSnsUrl(m.SigningCertURL, '.pem')) return null;
    const algorithm = m.SignatureVersion === '2' ? 'RSA-SHA256' : m.SignatureVersion === '1' ? 'RSA-SHA1' : null;
    if (!algorithm) return null;
    // Reject stale messages (replays): SNS retries for up to an hour.
    const age = Date.now() - Date.parse(m.Timestamp);
    if (!Number.isFinite(age) || age > 60 * 60 * 1000 || age < -5 * 60 * 1000) return null;
    let cert = this.certs.get(m.SigningCertURL);
    if (!cert) {
      cert = this.fetchCert(m.SigningCertURL);
      this.certs.set(m.SigningCertURL, cert);
      cert.catch(() => this.certs.delete(m.SigningCertURL));
    }
    try {
      const verifier = createVerify(algorithm);
      verifier.update(snsStringToSign(m), 'utf8');
      return verifier.verify(await cert, m.Signature, 'base64') ? m : null;
    } catch {
      return null;
    }
  }
}

export const SNS_VERIFIER = Symbol('SNS_VERIFIER');
