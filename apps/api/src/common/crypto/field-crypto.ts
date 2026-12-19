import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const PREFIX = 'enc:v1:';
const IV_BYTES = 12;

/**
 * AES-256-GCM field encryption plus an HMAC-SHA256 blind index.
 *
 * Ciphertext format: `enc:v1:<iv b64>:<tag b64>:<data b64>`. The `v1` marks
 * the key version so keys can be rotated later by adding `v2` alongside.
 */
export class FieldCrypto {
  private readonly key: Buffer;
  private readonly indexKey: Buffer;

  constructor(encryptionKeyB64: string, blindIndexKeyB64: string) {
    this.key = Buffer.from(encryptionKeyB64, 'base64');
    this.indexKey = Buffer.from(blindIndexKeyB64, 'base64');
    if (this.key.length !== 32) throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes');
    if (this.indexKey.length !== 32) throw new Error('BLIND_INDEX_KEY must be 32 bytes');
  }

  static isEncrypted(value: unknown): value is string {
    return typeof value === 'string' && value.startsWith(PREFIX);
  }

  encrypt(plaintext: string): string {
    if (FieldCrypto.isEncrypted(plaintext)) return plaintext;
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${data.toString('base64')}`;
  }

  decrypt(value: string): string {
    if (!FieldCrypto.isEncrypted(value)) return value;
    const [ivB64, tagB64, dataB64] = value.slice(PREFIX.length).split(':');
    if (!ivB64 || !tagB64 || dataB64 === undefined) throw new Error('Malformed ciphertext');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  }

  /** Deterministic keyed hash for equality lookups on encrypted values. */
  blindIndex(value: string): string {
    return createHmac('sha256', this.indexKey).update(value.trim().toLowerCase(), 'utf8').digest('hex');
  }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}
