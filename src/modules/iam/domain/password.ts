import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const KEY_LENGTH = 64;

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  'password',
  'password1',
  'contrasena',
  'contrasena1',
  '1234567890',
  '0123456789',
  'qwertyuiop',
  'barbetheus',
  'barberia123',
  'iloveyou123',
]);

/**
 * Returns a stable issue code when a NEW password is too weak, else null (SEC-004).
 * Applied on creation/reset only; login accepts any length so legacy accounts can still sign in.
 */
export function passwordPolicyViolation(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return 'too_short';
  if (password.length > PASSWORD_MAX_LENGTH) return 'too_long';
  if (new Set(password).size < 4) return 'too_repetitive';
  if (COMMON_PASSWORDS.has(password.toLowerCase())) return 'too_common';
  return null;
}

/** Zod schema for NEW passwords (account creation, onboarding, reset). */
export const newPasswordSchema = z
  .string()
  .max(PASSWORD_MAX_LENGTH)
  .superRefine((value, ctx) => {
    const issue = passwordPolicyViolation(value);
    if (issue) {
      ctx.addIssue({
        code: 'custom',
        message: `Password does not meet the policy (${issue}): minimum ${PASSWORD_MIN_LENGTH} characters, not trivially repetitive or common.`,
      });
    }
  });

/**
 * Hashes a staff password using Node's native scrypt with a 16-byte random salt.
 * Format: scrypt$<saltHex>$<derivedKeyHex>
 */
export function hashStaffPassword(plainPassword: string): string {
  if (passwordPolicyViolation(plainPassword) !== null) {
    throw new Error('Password does not meet the minimum policy.');
  }
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(plainPassword, salt, KEY_LENGTH).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

/**
 * Constant-time password verification against a stored scrypt hash.
 */
export function verifyStaffPassword(plainPassword: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const expected = Buffer.from(keyHex, 'hex');
    const actual = scryptSync(plainPassword, salt, expected.length);
    if (actual.length !== expected.length) return false;
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export type StaffPortalRole = 'owner' | 'manager' | 'receptionist' | 'barber';

export function resolveRoleHomePath(
  roleCode: string,
): '/admin' | '/reception' | '/barber' | '/superadmin' {
  if (roleCode === 'volantius_support') return '/superadmin';
  if (roleCode === 'barber') return '/barber';
  if (roleCode === 'receptionist') return '/reception';
  return '/admin';
}
