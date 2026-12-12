import { createHash, randomBytes } from 'node:crypto';

export const SESSION_COOKIE_NAME = 'bt_session';

export function generateOpaqueSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function extractSessionToken(request: Request): string | null {
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token.length >= 16) {
      return token;
    }
  }

  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) {
    return null;
  }

  for (const part of cookieHeader.split(';')) {
    const [rawName, ...rest] = part.trim().split('=');
    if (rawName === SESSION_COOKIE_NAME) {
      const value = rest.join('=').trim();
      if (value.length >= 16) {
        return decodeURIComponent(value);
      }
    }
  }

  return null;
}

/**
 * Builds a hardened session cookie header (SECURITY_SPECIFICATION.md §3).
 */
export function buildSessionCookieHeader(
  token: string,
  options: { readonly maxAgeSeconds: number; readonly secure: boolean },
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`,
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/** Expires the session cookie immediately (logout). Attributes must match the original cookie. */
export function buildClearedSessionCookieHeader(options: { readonly secure: boolean }): string {
  return buildSessionCookieHeader('', { maxAgeSeconds: 0, secure: options.secure });
}

/**
 * Validates Origin/Referer for cookie-authenticated mutations to mitigate CSRF (SECURITY_SPECIFICATION.md §3).
 */
export function isValidCsrfOrigin(request: Request, allowedOrigin: string): boolean {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  // Pure Bearer-token API clients are not vulnerable to cookie CSRF
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    return true;
  }

  const origin = request.headers.get('origin');
  if (!origin) {
    return false;
  }

  try {
    return new URL(origin).origin === new URL(allowedOrigin).origin;
  } catch {
    return false;
  }
}
