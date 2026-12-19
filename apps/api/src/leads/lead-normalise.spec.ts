import {
  dedupeHash,
  mergeLead,
  normaliseDomain,
  normaliseEmail,
  normaliseName,
  normalisePhone,
  normaliseWebsite,
  pickEmail,
} from './lead-normalise';

describe('normaliseName', () => {
  it.each([
    ['Indus Loom Works (Pvt.) Ltd.', 'indus loom works'],
    ['  CRESCENT   Yarn Co ', 'crescent yarn'],
    ['Café Textiles & Sons Private Limited', 'cafe textiles and sons'],
    ['Ltd', 'ltd'],
  ])('%s → %s', (input, expected) => {
    expect(normaliseName(input)).toBe(expected);
  });
});

describe('normaliseDomain', () => {
  it.each([
    ['https://www.example.com/contact', 'example.com'],
    ['shop.example.co.uk', 'example.co.uk'],
    ['HTTP://WWW.Alpha-Textiles.COM.PK', 'alpha-textiles.com.pk'],
    ['http://www.alpha-textiles.test/', 'alpha-textiles.test'],
    ['http://192.168.1.10', null],
    ['localhost', null],
    ['', null],
    [null, null],
  ])('%s → %s', (input, expected) => {
    expect(normaliseDomain(input)).toBe(expected);
  });
});

describe('normaliseWebsite', () => {
  it('adds https to bare hosts and rejects other schemes', () => {
    expect(normaliseWebsite('example.com')).toBe('https://example.com/');
    expect(normaliseWebsite('ftp://example.com')).toBeNull();
    expect(normaliseWebsite('HTTP://Example.com/About')).toBe('http://example.com/About');
    expect(normaliseWebsite('javascript:alert(1)')).toBeNull();
  });
});

describe('normalisePhone', () => {
  it('formats local numbers with the default country', () => {
    expect(normalisePhone('021 3456 7890', 'PK')).toBe('+922134567890');
    expect(normalisePhone('+92 300 1234567')).toBe('+923001234567');
  });
  it('rejects invalid numbers', () => {
    expect(normalisePhone('12345', 'PK')).toBeNull();
    expect(normalisePhone('not a phone')).toBeNull();
    expect(normalisePhone(null)).toBeNull();
  });
});

describe('normaliseEmail / pickEmail', () => {
  it('lowercases and validates', () => {
    expect(normaliseEmail(' Info@Example.COM ')).toBe('info@example.com');
    expect(normaliseEmail('mailto:sales@example.com')).toBe('sales@example.com');
    expect(normaliseEmail('no-at-sign.example.com')).toBeNull();
    expect(normaliseEmail('a@b')).toBeNull();
  });
  it("prefers an address on the company's own domain", () => {
    expect(pickEmail(['someone@gmail.com', 'sales@alpha.com'], 'alpha.com')).toBe('sales@alpha.com');
    expect(pickEmail(['someone@gmail.com'], 'alpha.com')).toBe('someone@gmail.com');
    expect(pickEmail(['bad'], 'alpha.com')).toBeNull();
  });
});

describe('dedupeHash', () => {
  it('uses the domain when there is one', () => {
    const a = dedupeHash({ domain: 'alpha.com', normalizedName: 'alpha', phoneE164: '+922134567890', city: 'Karachi' });
    const b = dedupeHash({ domain: 'alpha.com', normalizedName: 'other name', phoneE164: null, city: null });
    expect(a).toBe(b);
  });
  it('falls back to name + phone + city, case-insensitive on city', () => {
    const a = dedupeHash({ domain: null, normalizedName: 'alpha', phoneE164: '+922134567890', city: 'Karachi' });
    const b = dedupeHash({ domain: null, normalizedName: 'alpha', phoneE164: '+922134567890', city: ' karachi ' });
    const c = dedupeHash({ domain: null, normalizedName: 'alpha', phoneE164: '+922134567891', city: 'Karachi' });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
  it('matches the seed format for domain hashes', () => {
    // seed.ts: sha256(`domain:${domain}`)
    expect(dedupeHash({ domain: 'x.example', normalizedName: '', phoneE164: null, city: null })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('mergeLead', () => {
  const existing = { name: 'Alpha', website: 'https://alpha.com/', email: 'old@alpha.com', phoneE164: null, city: 'Karachi', country: 'PK' };

  it('takes every non-empty incoming value (most recent wins)', () => {
    expect(mergeLead(existing, { email: 'new@alpha.com', phoneE164: '+922134567890' }, [])).toEqual({
      email: 'new@alpha.com',
      phoneE164: '+922134567890',
    });
  });
  it('never blanks a field with an empty value', () => {
    expect(mergeLead(existing, { email: null, city: '' }, [])).toEqual({});
  });
  it('keeps fields an admin edited by hand', () => {
    expect(mergeLead(existing, { email: 'new@alpha.com', city: 'Lahore' }, ['email'])).toEqual({ city: 'Lahore' });
  });
  it('returns nothing when values are the same', () => {
    expect(mergeLead(existing, { name: 'Alpha', city: 'Karachi' }, [])).toEqual({});
  });
});
