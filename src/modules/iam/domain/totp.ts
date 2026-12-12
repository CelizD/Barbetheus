import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { timingSafeEqual } from 'node:crypto';

/**
 * RFC 6238 TOTP (HMAC-SHA1, 6 digits, 30 s step) implemented with node:crypto only
 * (no new dependency; AGENTS.md §5). Compatible with Google/Microsoft Authenticator, 1Password, Authy.
 */
export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_DEFAULT_WINDOW = 1;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.replace(/=+$/g, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) {
      throw new RangeError('Invalid base32 character.');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** 160-bit random shared secret, base32 encoded (RFC 4226 §4 recommends >= 128 bits). */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function currentTotpStep(now: Date): number {
  return Math.floor(now.getTime() / 1000 / TOTP_STEP_SECONDS);
}

export function computeTotp(secretBase32: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32Decode(secretBase32)).update(counter).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

/**
 * Verifies a code within ±window steps in constant time per candidate.
 * Returns the matched step (needed for replay protection) or null.
 * Steps <= `lastUsedStep` are rejected so a code can never be used twice (SEC-005).
 */
export function verifyTotp(params: {
  readonly secretBase32: string;
  readonly code: string;
  readonly now: Date;
  readonly window?: number;
  readonly lastUsedStep?: number | null;
}): number | null {
  const { secretBase32, code, now } = params;
  if (!/^\d{6}$/.test(code)) {
    return null;
  }
  const window = params.window ?? TOTP_DEFAULT_WINDOW;
  const center = currentTotpStep(now);
  const provided = Buffer.from(code, 'utf8');
  let matched: number | null = null;
  for (let delta = -window; delta <= window; delta += 1) {
    const step = center + delta;
    const expected = Buffer.from(computeTotp(secretBase32, step), 'utf8');
    if (timingSafeEqual(expected, provided) && matched === null) {
      matched = step;
    }
  }
  if (matched === null) return null;
  if (params.lastUsedStep !== undefined && params.lastUsedStep !== null) {
    if (matched <= params.lastUsedStep) return null;
  }
  return matched;
}

export function buildOtpAuthUri(params: {
  readonly secretBase32: string;
  readonly issuer: string;
  readonly accountLabel: string;
}): string {
  const label = encodeURIComponent(`${params.issuer}:${params.accountLabel}`);
  const query = new URLSearchParams({
    secret: params.secretBase32,
    issuer: params.issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

/* ------------------------- secret-at-rest encryption ------------------------- */

function deriveKey(keyMaterial: string): Buffer {
  return createHash('sha256').update(keyMaterial, 'utf8').digest();
}

/** AES-256-GCM. Format: v1.<iv b64url>.<tag b64url>.<ciphertext b64url>. */
export function encryptSecret(plain: string, keyMaterial: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(keyMaterial), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv, tag, ciphertext]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

export function decryptSecret(payload: string, keyMaterial: string): string {
  const [version, iv, tag, data] = payload.split('.');
  if (version !== 'v1' || !iv || !tag || !data) {
    throw new Error('Unsupported MFA secret format.');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    deriveKey(keyMaterial),
    Buffer.from(iv, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(data, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}
