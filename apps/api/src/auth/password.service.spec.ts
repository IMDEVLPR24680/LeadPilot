import { checkPasswordPolicy } from './password.service';

const settings = { passwordMinLength: 12 };
const codes = (pw: string, ctx = {}) => checkPasswordPolicy(pw, settings, ctx).map((v) => v.code);

describe('checkPasswordPolicy', () => {
  it('accepts a strong password', () => {
    expect(codes('Correct-Horse-42')).toEqual([]);
  });
  it('enforces the minimum length', () => {
    expect(codes('Ab1!xyz')).toContain('TOO_SHORT');
  });
  it('requires three character classes', () => {
    expect(codes('alllowercaseletters')).toContain('TOO_SIMPLE');
    expect(codes('lowercase-and-symbols-1')).not.toContain('TOO_SIMPLE');
  });
  it('rejects passwords containing the email local part or name', () => {
    expect(codes('Muhammad-Secure-9', { email: 'muhammad@example.com' })).toContain('CONTAINS_EMAIL');
    expect(codes('Fatima-Secure-99x', { name: 'Fatima Khan' })).toContain('CONTAINS_NAME');
  });
  it('rejects common words', () => {
    expect(codes('MyPassword-2026!')).toContain('TOO_COMMON');
  });
});
