import { randomBytes } from 'node:crypto';
import { FieldCrypto, safeEqual } from './field-crypto';

const key = () => randomBytes(32).toString('base64');

describe('FieldCrypto', () => {
  const crypto = new FieldCrypto(key(), key());

  it('round-trips a value', () => {
    const ct = crypto.encrypt('ali@example.com');
    expect(ct).toMatch(/^enc:v1:/);
    expect(ct).not.toContain('ali@example.com');
    expect(crypto.decrypt(ct)).toBe('ali@example.com');
  });

  it('uses a fresh IV each time', () => {
    expect(crypto.encrypt('same')).not.toBe(crypto.encrypt('same'));
  });

  it('does not double-encrypt', () => {
    const ct = crypto.encrypt('x');
    expect(crypto.encrypt(ct)).toBe(ct);
  });

  it('passes plaintext through decrypt unchanged', () => {
    expect(crypto.decrypt('plain')).toBe('plain');
  });

  it('rejects tampered ciphertext', () => {
    const ct = crypto.encrypt('secret');
    const parts = ct.split(':');
    const data = Buffer.from(parts[4]!, 'base64');
    data[0] = data[0]! ^ 0xff;
    parts[4] = data.toString('base64');
    expect(() => crypto.decrypt(parts.join(':'))).toThrow();
  });

  it('rejects ciphertext from another key', () => {
    const other = new FieldCrypto(key(), key());
    expect(() => other.decrypt(crypto.encrypt('secret'))).toThrow();
  });

  it('blind index is deterministic and case/space-insensitive', () => {
    expect(crypto.blindIndex(' Ali@Example.com ')).toBe(crypto.blindIndex('ali@example.com'));
    expect(crypto.blindIndex('a@example.com')).not.toBe(crypto.blindIndex('b@example.com'));
  });

  it('rejects keys of the wrong length', () => {
    expect(() => new FieldCrypto(randomBytes(16).toString('base64'), key())).toThrow();
  });

  it('safeEqual compares strings', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});
