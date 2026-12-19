import { base32Decode, base32Encode, generateTotpSecret, hotp, otpauthUrl, totp, verifyTotp } from './totp';

// RFC 6238 Appendix B test vectors (SHA1), secret = ASCII "12345678901234567890".
const RFC_SECRET = Buffer.from('12345678901234567890', 'ascii');
const RFC_SECRET_B32 = base32Encode(RFC_SECRET);

describe('base32', () => {
  it('round-trips', () => {
    const buf = Buffer.from('hello world, totp');
    expect(base32Decode(base32Encode(buf))).toEqual(buf);
  });
  it('matches the RFC 4648 vector', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
  });
  it('rejects invalid characters', () => {
    expect(() => base32Decode('0189')).toThrow();
  });
});

describe('hotp (RFC 4226 Appendix D)', () => {
  const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
  it.each(expected.map((code, counter) => [counter, code]))('counter %i → %s', (counter, code) => {
    expect(hotp(RFC_SECRET, counter as number)).toBe(code);
  });
});

describe('totp (RFC 6238 Appendix B, 6 digits)', () => {
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
  ])('t=%i → %s', (seconds, code) => {
    expect(totp(RFC_SECRET_B32, (seconds as number) * 1000)).toBe(code);
  });
});

describe('verifyTotp', () => {
  const secret = generateTotpSecret();
  const now = 1_800_000_000_000;

  it('accepts the current code and returns its step', () => {
    expect(verifyTotp(secret, totp(secret, now), now)).toBe(Math.floor(now / 30000));
  });
  it('accepts one step of clock drift either way', () => {
    expect(verifyTotp(secret, totp(secret, now - 30000), now)).not.toBeNull();
    expect(verifyTotp(secret, totp(secret, now + 30000), now)).not.toBeNull();
  });
  it('rejects codes two steps away', () => {
    expect(verifyTotp(secret, totp(secret, now - 60000), now)).toBeNull();
  });
  it('rejects malformed codes', () => {
    expect(verifyTotp(secret, '12345', now)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', now)).toBeNull();
  });
});

describe('otpauthUrl', () => {
  it('builds a provisioning URI', () => {
    const url = otpauthUrl({ secret: 'ABC', accountName: 'a@b.com', issuer: 'LeadPilot' });
    expect(url).toBe('otpauth://totp/LeadPilot%3Aa%40b.com?secret=ABC&issuer=LeadPilot&algorithm=SHA1&digits=6&period=30');
  });
});
