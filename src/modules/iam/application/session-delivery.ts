import { getServerEnv } from '@/shared/config/env';
import { buildSessionCookieHeader } from '../domain/session';

export const SESSION_TTL_SECONDS = 12 * 60 * 60;

/**
 * Browsers ask for `X-Session-Delivery: cookie`: the opaque token travels only in an
 * HttpOnly SameSite=Strict cookie and is removed from the JSON body, so page scripts
 * (and any XSS) never see it. API clients keep the bearer token in the body (SEC-001).
 */
export function deliverSession<T extends { readonly sessionToken: string }>(
  request: Request,
  result: T,
  maxAgeSeconds: number = SESSION_TTL_SECONDS,
): { readonly body: Omit<T, 'sessionToken'> | T; readonly headers: Record<string, string> } {
  if (request.headers.get('x-session-delivery')?.toLowerCase() !== 'cookie') {
    return { body: result, headers: {} };
  }
  const { sessionToken, ...rest } = result;
  return {
    body: rest,
    headers: {
      'Set-Cookie': buildSessionCookieHeader(sessionToken, {
        maxAgeSeconds,
        secure: getServerEnv().NEXT_PUBLIC_APP_URL.startsWith('https://'),
      }),
    },
  };
}
