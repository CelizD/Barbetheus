import { describe, expect, it } from 'vitest';
import {
  hashStaffPassword,
  passwordPolicyViolation,
  resolveRoleHomePath,
  verifyStaffPassword,
} from './password';

describe('Staff password hashing & role home routing', () => {
  it('hashes and verifies passwords in constant time and rejects mismatches', () => {
    const hash = hashStaffPassword('Barber2026!');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(verifyStaffPassword('Barber2026!', hash)).toBe(true);
    expect(verifyStaffPassword('WrongPass1!', hash)).toBe(false);
    expect(verifyStaffPassword('Barber2026!', 'invalid-hash')).toBe(false);
    expect(() => hashStaffPassword('123')).toThrow();
    expect(() => hashStaffPassword('short123')).toThrow();
  });

  it('maps each staff role to its dedicated workspace route', () => {
    expect(resolveRoleHomePath('owner')).toBe('/admin');
    expect(resolveRoleHomePath('manager')).toBe('/admin');
    expect(resolveRoleHomePath('receptionist')).toBe('/reception');
    expect(resolveRoleHomePath('barber')).toBe('/barber');
    expect(resolveRoleHomePath('volantius_support')).toBe('/superadmin');
  });

  it('enforces the new-password policy without locking out legacy logins', () => {
    expect(passwordPolicyViolation('Barber2026!')).toBeNull();
    expect(passwordPolicyViolation('abc123')).toBe('too_short');
    expect(passwordPolicyViolation('aaaaaaaaaaaa')).toBe('too_repetitive');
    expect(passwordPolicyViolation('Password1')).toBe('too_short');
    expect(passwordPolicyViolation('1234567890')).toBe('too_common');
    expect(passwordPolicyViolation('x'.repeat(129))).toBe('too_long');
  });
});
