import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '@/shared/http/errors';

export interface GeneratedApiKey {
  readonly plaintextKey: string;
  readonly keyPrefix: string;
  readonly keyHash: string;
}

/**
 * Generates a scoped tenant API key (`bt_live_<hex>`) and its SHA-256 hash.
 * Only `keyPrefix` and `keyHash` are ever persisted in PostgreSQL.
 */
export function generateScopedApiKey(): GeneratedApiKey {
  const raw = randomBytes(24).toString('hex');
  const plaintextKey = `bt_live_${raw}`;
  const keyPrefix = plaintextKey.slice(0, 16);
  const keyHash = hashSecretToken(plaintextKey);
  return { plaintextKey, keyPrefix, keyHash };
}

/**
 * Generates a cryptographically random one-time token for password reset or magic links.
 */
export function generateActionToken(): { readonly token: string; readonly tokenHash: string } {
  const token = randomBytes(24).toString('base64url');
  return { token, tokenHash: hashSecretToken(token) };
}

export function hashSecretToken(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^\[?::1\]?$/,
  /\.local$/i,
  /\.internal$/i,
];

/**
 * Validates outbound webhook URLs against SSRF (HTTPS only, blocks loopback & RFC1918 hosts).
 */
export function validateWebhookEndpointUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'targetUrl', issue: 'Invalid webhook URL.' }],
    });
  }

  if (parsed.protocol !== 'https:') {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'targetUrl', issue: 'Webhook URL must use HTTPS.' }],
    });
  }

  const host = parsed.hostname.toLowerCase();
  if (PRIVATE_HOST_PATTERNS.some((re) => re.test(host))) {
    throw new AppError('VALIDATION_ERROR', {
      details: [
        { field: 'targetUrl', issue: 'Private or loopback webhook hosts are not allowed.' },
      ],
    });
  }

  return parsed.toString();
}
