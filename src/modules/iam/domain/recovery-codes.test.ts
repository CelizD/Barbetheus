import { describe, expect, it } from 'vitest';
import { generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode } from './recovery-codes';

describe('MFA recovery codes (SEC-005)', () => {
  it('generates 10 unique well-formed codes', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
  });

  it('normalizes case, separators and look-alike letters; rejects malformed input', () => {
    expect(normalizeRecoveryCode('ab3d9-k2m7q')).toBe('AB3D9K2M7Q');
    expect(normalizeRecoveryCode(' AB3D9 K2M7Q ')).toBe('AB3D9K2M7Q');
    expect(normalizeRecoveryCode('OIL00-11111')).toBe('0110011111');
    expect(normalizeRecoveryCode('short')).toBeNull();
    expect(normalizeRecoveryCode('AB3D9-K2M7U')).toBeNull();
  });

  it('hashes deterministically per key and never equals the code', () => {
    const h = hashRecoveryCode('AB3D9K2M7Q', 'key-one-key-one');
    expect(h).toHaveLength(64);
    expect(h).toBe(hashRecoveryCode('AB3D9K2M7Q', 'key-one-key-one'));
    expect(h).not.toBe(hashRecoveryCode('AB3D9K2M7Q', 'key-two-key-two'));
  });
});
