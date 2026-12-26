import { describe, expect, it } from 'vitest';
import {
  base32Decode, base32Encode, generateRecoveryCodes, generateTotpSecret,
  normalizeRecoveryCode, totpCode, totpUri, verifyTotp,
} from './mfa.service.js';

describe('standard-library TOTP and recovery codes', () => {
  it('matches the RFC 6238 SHA-1 vector and accepts bounded clock drift', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
    expect(totpCode(secret, 1)).toBe('287082');
    const now = 59_000;
    expect(verifyTotp(secret, '287082', now)).toEqual({ valid: true, step: 1 });
    expect(verifyTotp(secret, '287082', 89_000)).toEqual({ valid: true, step: 1 });
    expect(verifyTotp(secret, '287082', 149_000).valid).toBe(false);
    expect(verifyTotp(secret, '000000', now).valid).toBe(false);
    expect(verifyTotp(secret, 'notsix', now).valid).toBe(false);
  });

  it('generates distinct high-entropy secrets, URIs and one-time recovery codes', () => {
    const first = generateTotpSecret();
    const second = generateTotpSecret();
    expect(first).not.toBe(second);
    expect(base32Decode(first)).toHaveLength(20);
    expect(totpUri('Gurach', 'operator', first)).toContain(`secret=${first}`);
    expect(totpUri('Gurach', 'operator', first)).toContain('issuer=Gurach');
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(codes.every((code) => /^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/.test(code))).toBe(true);
    expect(normalizeRecoveryCode(` ${codes[0]!.toLowerCase()} `)).toMatch(/^[A-F0-9]{16}$/);
  });
});
