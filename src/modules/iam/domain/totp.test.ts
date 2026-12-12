import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  buildOtpAuthUri,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpCode,
  generateTotpSecret,
  totpStepAt,
  verifyTotpCode,
} from './totp';

// RFC 6238 Appendix B test secret ("12345678901234567890") in base32.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890', 'ascii'));

describe('TOTP (RFC 6238) and secret envelope', () => {
  it('matches the RFC 6238 SHA-1 vectors (last 6 digits)', () => {
    expect(generateTotpCode(RFC_SECRET, 59_000)).toBe('287082');
    expect(generateTotpCode(RFC_SECRET, 1_111_111_109_000)).toBe('081804');
    expect(generateTotpCode(RFC_SECRET, 2_000_000_000_000)).toBe('279037');
  });

  it('round-trips base32', () => {
    const secret = generateTotpSecret();
    expect(base32Encode(base32Decode(secret))).toBe(secret);
    expect(() => base32Decode('not*base32')).toThrow();
  });

  it('accepts codes within the drift window and rejects others', () => {
    const now = 1_700_000_000_000;
    const code = generateTotpCode(RFC_SECRET, now);
    expect(verifyTotpCode({ base32Secret: RFC_SECRET, code, timeMs: now })).toBe(totpStepAt(now));
    expect(verifyTotpCode({ base32Secret: RFC_SECRET, code, timeMs: now + 30_000 })).toBe(
      totpStepAt(now),
    );
    expect(verifyTotpCode({ base32Secret: RFC_SECRET, code, timeMs: now + 120_000 })).toBeNull();
    expect(verifyTotpCode({ base32Secret: RFC_SECRET, code: '12345', timeMs: now })).toBeNull();
    expect(verifyTotpCode({ base32Secret: RFC_SECRET, code: 'abcdef', timeMs: now })).toBeNull();
  });

  it('rejects replay of an already consumed time step', () => {
    const now = 1_700_000_000_000;
    const code = generateTotpCode(RFC_SECRET, now);
    const step = verifyTotpCode({ base32Secret: RFC_SECRET, code, timeMs: now });
    expect(step).not.toBeNull();
    expect(
      verifyTotpCode({ base32Secret: RFC_SECRET, code, timeMs: now, lastUsedStep: step }),
    ).toBeNull();
  });

  it('encrypts secrets at rest with authenticated encryption', () => {
    const key = 'unit-test-master-key-123456';
    const envelope = encryptTotpSecret(RFC_SECRET, key);
    expect(envelope.startsWith('v1.')).toBe(true);
    expect(envelope).not.toContain(RFC_SECRET);
    expect(decryptTotpSecret(envelope, key)).toBe(RFC_SECRET);
    expect(() => decryptTotpSecret(envelope, 'another-master-key-654321')).toThrow();
    expect(() => decryptTotpSecret(`${envelope}x`, key)).toThrow();
    expect(() => encryptTotpSecret(RFC_SECRET, 'short')).toThrow();
  });

  it('builds a standard otpauth URI', () => {
    const uri = buildOtpAuthUri({
      issuer: 'BARBETHEUS',
      accountName: 'dueno@barberia.com',
      base32Secret: RFC_SECRET,
    });
    expect(uri.startsWith('otpauth://totp/BARBETHEUS%3Adueno%40barberia.com?')).toBe(true);
    expect(uri).toContain(`secret=${RFC_SECRET}`);
    expect(uri).toContain('period=30');
  });
});
