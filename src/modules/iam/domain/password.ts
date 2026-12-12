import { randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: string,
  keylen: number,
) => Promise<Buffer>;

/** Minimum length for NEW passwords (login accepts older, shorter ones until changed). */
export const MIN_NEW_PASSWORD_LENGTH = 10;

/** Valid-shaped hash used to spend equal time when the email is unknown (anti-enumeration). */
export const DUMMY_PASSWORD_HASH = `scrypt$${'0'.repeat(32)}$${'0'.repeat(128)}`;

const KEY_LENGTH = 64;

/**
 * Hashes a staff password using Node's native scrypt with a 16-byte random salt.
 * Format: scrypt$<saltHex>$<derivedKeyHex>
 */
export function hashStaffPassword(plainPassword: string): string {
  if (plainPassword.length < 6) {
    throw new Error('Password must be at least 6 characters long.');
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

/** Non-blocking variant for request handlers (scrypt would otherwise stall the event loop). */
export async function verifyStaffPasswordAsync(
  plainPassword: string,
  storedHash: string,
): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const expected = Buffer.from(keyHex, 'hex');
    const actual = await scryptAsync(plainPassword, salt, expected.length);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export type StaffPortalRole = 'owner' | 'manager' | 'receptionist' | 'barber';

export function resolveRoleHomePath(roleCode: string): '/admin' | '/reception' | '/barber' {
  if (roleCode === 'barber') return '/barber';
  if (roleCode === 'receptionist') return '/reception';
  return '/admin';
}
