import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { timingSafeEqual } from 'node:crypto';

/**
 * RFC 6238 TOTP (SHA-1, 6 digits, 30 s) with RFC 4648 base32 secrets (SEC-005).
 * Pure functions: the caller supplies time so behaviour is deterministic in tests.
 */
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_DEFAULT_WINDOW = 1;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(encoded: string): Buffer {
  const clean = encoded.replace(/=+$/u, '').replace(/\s+/gu, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) {
      throw new Error('Invalid base32 character.');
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

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpStepAt(timeMs: number): number {
  return Math.floor(timeMs / 1000 / TOTP_PERIOD_SECONDS);
}

export function hotp(secret: Buffer, counter: number): string {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', secret).update(buf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

export function generateTotpCode(base32Secret: string, timeMs: number): string {
  return hotp(base32Decode(base32Secret), totpStepAt(timeMs));
}

/**
 * Verifies a code inside ±window steps. Returns the matched time step (so the caller can
 * persist it and reject replays of the same step) or null.
 * Steps <= `lastUsedStep` are rejected to block code replay.
 */
export function verifyTotpCode(params: {
  readonly base32Secret: string;
  readonly code: string;
  readonly timeMs: number;
  readonly window?: number;
  readonly lastUsedStep?: number | null;
}): number | null {
  if (!/^\d{6}$/u.test(params.code)) {
    return null;
  }
  const secret = base32Decode(params.base32Secret);
  const current = totpStepAt(params.timeMs);
  const window = params.window ?? TOTP_DEFAULT_WINDOW;
  const provided = Buffer.from(params.code, 'utf8');
  let matched: number | null = null;
  for (let step = current - window; step <= current + window; step += 1) {
    const expected = Buffer.from(hotp(secret, step), 'utf8');
    // Constant-time compare for every candidate step (no early exit on match).
    if (timingSafeEqual(expected, provided) && matched === null) {
      matched = step;
    }
  }
  if (matched === null) {
    return null;
  }
  if (params.lastUsedStep != null && matched <= params.lastUsedStep) {
    return null;
  }
  return matched;
}

export function buildOtpAuthUri(params: {
  readonly issuer: string;
  readonly accountName: string;
  readonly base32Secret: string;
}): string {
  const label = encodeURIComponent(`${params.issuer}:${params.accountName}`);
  const query = new URLSearchParams({
    secret: params.base32Secret,
    issuer: params.issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

function deriveKey(masterKey: string): Buffer {
  if (masterKey.length < 16) {
    throw new Error('MFA_ENCRYPTION_KEY must be at least 16 characters.');
  }
  return createHash('sha256').update(masterKey, 'utf8').digest();
}

/**
 * AES-256-GCM envelope for TOTP secrets at rest. Format: v1.<iv>.<tag>.<ciphertext> (base64url).
 */
export function encryptTotpSecret(base32Secret: string, masterKey: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(masterKey), iv);
  const ciphertext = Buffer.concat([cipher.update(base32Secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv, tag, ciphertext]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

export function decryptTotpSecret(envelope: string, masterKey: string): string {
  const [version, iv, tag, ciphertext] = envelope.split('.');
  if (version !== 'v1' || !iv || !tag || !ciphertext) {
    throw new Error('Unsupported TOTP secret envelope.');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    deriveKey(masterKey),
    Buffer.from(iv, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}
