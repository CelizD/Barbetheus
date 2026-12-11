import { describe, expect, it } from 'vitest';
import { hashStaffPassword, resolveRoleHomePath, verifyStaffPassword } from './password';

describe('Staff password hashing & role home routing', () => {
  it('hashes and verifies passwords in constant time and rejects mismatches', () => {
    const hash = hashStaffPassword('Barber2026!');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(verifyStaffPassword('Barber2026!', hash)).toBe(true);
    expect(verifyStaffPassword('WrongPass1!', hash)).toBe(false);
    expect(verifyStaffPassword('Barber2026!', 'invalid-hash')).toBe(false);
    expect(() => hashStaffPassword('123')).toThrow();
  });

  it('maps each staff role to its dedicated workspace route', () => {
    expect(resolveRoleHomePath('owner')).toBe('/admin');
    expect(resolveRoleHomePath('manager')).toBe('/admin');
    expect(resolveRoleHomePath('receptionist')).toBe('/reception');
    expect(resolveRoleHomePath('barber')).toBe('/barber');
  });
});
