import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  buildOtpAuthUri,
  computeTotp,
  currentTotpStep,
  decryptSecret,
  encryptSecret,
  generateTotpSecret,
  verifyTotp,
} from './totp';

// RFC 6238 Appendix B (SHA-1): secret "12345678901234567890", 8 digits -> we use the last 6.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890', 'ascii'));

describe('TOTP (RFC 6238) — SEC-005', () => {
  it('matches the RFC 6238 SHA-1 test vectors', () => {
    const vectors: ReadonlyArray<readonly [number, string]> = [
      [59, '287082'],
      [1111111109, '081804'],
      [1111111111, '050471'],
      [1234567890, '005924'],
      [2000000000, '279037'],
    ];
    for (const [unix, expected] of vectors) {
      expect(computeTotp(RFC_SECRET, Math.floor(unix / 30))).toBe(expected);
    }
  });

  it('round-trips base32 and generates 160-bit secrets', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Encode(base32Decode(secret))).toBe(secret);
    expect(() => base32Decode('not*valid')).toThrow();
  });

  it('accepts ±1 step drift, rejects farther codes and malformed input', () => {
    const now = new Date(1_700_000_000_000);
    const step = currentTotpStep(now);
    expect(verifyTotp({ secretBase32: RFC_SECRET, code: computeTotp(RFC_SECRET, step), now })).toBe(
      step,
    );
    expect(
      verifyTotp({ secretBase32: RFC_SECRET, code: computeTotp(RFC_SECRET, step - 1), now }),
    ).toBe(step - 1);
    expect(
      verifyTotp({ secretBase32: RFC_SECRET, code: computeTotp(RFC_SECRET, step + 2), now }),
    ).toBeNull();
    expect(verifyTotp({ secretBase32: RFC_SECRET, code: '12345', now })).toBeNull();
    expect(verifyTotp({ secretBase32: RFC_SECRET, code: 'abcdef', now })).toBeNull();
  });

  it('rejects replay of an already used step (anti-replay)', () => {
    const now = new Date(1_700_000_000_000);
    const step = currentTotpStep(now);
    const code = computeTotp(RFC_SECRET, step);
    expect(verifyTotp({ secretBase32: RFC_SECRET, code, now, lastUsedStep: step - 1 })).toBe(step);
    expect(verifyTotp({ secretBase32: RFC_SECRET, code, now, lastUsedStep: step })).toBeNull();
    // An OLDER code than the last used one is also rejected.
    expect(
      verifyTotp({
        secretBase32: RFC_SECRET,
        code: computeTotp(RFC_SECRET, step - 1),
        now,
        lastUsedStep: step,
      }),
    ).toBeNull();
  });

  it('builds an otpauth URI without leaking extra data', () => {
    const uri = buildOtpAuthUri({
      secretBase32: 'ABC234',
      issuer: 'BARBETHEUS',
      accountLabel: 'Ana Pérez',
    });
    expect(uri.startsWith('otpauth://totp/BARBETHEUS%3AAna%20P%C3%A9rez?')).toBe(true);
    expect(uri).toContain('secret=ABC234');
    expect(uri).toContain('period=30');
  });

  it('encrypts secrets at rest with AES-256-GCM and detects tampering', () => {
    const key = 'k'.repeat(40);
    const secret = generateTotpSecret();
    const blob = encryptSecret(secret, key);
    expect(blob).not.toContain(secret);
    expect(decryptSecret(blob, key)).toBe(secret);
    expect(encryptSecret(secret, key)).not.toBe(blob); // random IV
    expect(() => decryptSecret(blob, 'z'.repeat(40))).toThrow();
    const parts = blob.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptSecret(parts.join('.'), key)).toThrow();
    expect(() => decryptSecret('v2.a.b.c', key)).toThrow();
  });
});
