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
