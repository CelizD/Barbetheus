import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  passwordPolicyViolation,
} from '@/shared/security/password-policy';

const KEY_LENGTH = 64;

export {
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  passwordPolicyViolation,
} from '@/shared/security/password-policy';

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
