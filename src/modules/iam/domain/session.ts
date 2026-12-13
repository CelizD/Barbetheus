import { createHash, randomBytes } from 'node:crypto';

export const SESSION_COOKIE_NAME = 'bt_session';

export function generateOpaqueSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token.length >= 16) return token;
  }
  return null;
}

export function extractSessionToken(request: Request): string | null {
  const bearer = extractBearerToken(request);
  if (bearer) return bearer;

  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) {
    return null;
  }

  for (const part of cookieHeader.split(';')) {
    const [rawName, ...rest] = part.trim().split('=');
    if (rawName === SESSION_COOKIE_NAME) {
      const value = rest.join('=').trim();
      if (value.length >= 16) {
        try {
          return decodeURIComponent(value);
        } catch {
          return null; // malformed percent-encoding: treat as no session, never a 500
        }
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
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`,
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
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
  if (extractBearerToken(request)) return true;

  const origin = request.headers.get('origin');
  try {
    const allowed = new URL(allowedOrigin);
    if (allowed.protocol !== 'https:' && allowed.protocol !== 'http:') return false;
    const expected = allowed.origin;
    // Origin takes precedence, including an explicitly opaque ("null") origin.
    if (origin !== null) return origin === expected;
    // Some browsers omit Origin; only an exact same-origin Referer may substitute.
    const referer = request.headers.get('referer');
    if (!referer) return false;
    const source = new URL(referer);
    return source.protocol === allowed.protocol && source.origin === expected;
  } catch {
    return false;
  }
}
