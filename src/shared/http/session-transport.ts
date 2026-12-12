import { NextResponse } from 'next/server';
import { buildSessionCookieHeader } from '@/modules/iam';
import { getServerEnv } from '@/shared/config/env';
import type { RequestId } from '@/shared/kernel/ids';
import type { ApiSuccessEnvelope } from './response';

/** Cookie lifetime; the server-side session row (≤ 12 h) stays the authority. */
export const SESSION_COOKIE_MAX_AGE_SECONDS = 8 * 60 * 60;

/**
 * Non-browser clients (scripts, tests) may ask for the raw token in the body. Browsers never do:
 * their session lives in an HttpOnly cookie that JavaScript (and therefore XSS) cannot read.
 * Under NODE_ENV=test the token is always included so integration suites can use Bearer.
 */
function wantsTokenInBody(request: Request): boolean {
  return (
    request.headers.get('x-return-session-token') === '1' || getServerEnv().NODE_ENV === 'test'
  );
}

function cookieIsSecure(): boolean {
  return getServerEnv().NEXT_PUBLIC_APP_URL.startsWith('https://');
}

/**
 * Success response that moves `sessionToken` out of the JSON body and into a hardened
 * `HttpOnly; SameSite=Lax` cookie (Secure over https).
 */
export function jsonSessionSuccess<TData extends { readonly sessionToken?: string }>(
  request: Request,
  data: TData,
  options: { requestId: RequestId; status?: number },
): NextResponse<ApiSuccessEnvelope<Omit<TData, 'sessionToken'> | TData>> {
  const { sessionToken, ...rest } = data;
  const body = sessionToken && wantsTokenInBody(request) ? data : rest;
  const response = NextResponse.json(
    { data: body, meta: { requestId: options.requestId } },
    {
      status: options.status ?? 200,
      headers: { 'X-Request-Id': options.requestId, 'Cache-Control': 'no-store' },
    },
  );
  if (sessionToken) {
    response.headers.append(
      'Set-Cookie',
      buildSessionCookieHeader(sessionToken, {
        maxAgeSeconds: SESSION_COOKIE_MAX_AGE_SECONDS,
        secure: cookieIsSecure(),
      }),
    );
  }
  return response as NextResponse<ApiSuccessEnvelope<Omit<TData, 'sessionToken'> | TData>>;
}

/** `Set-Cookie` value that expires the session cookie immediately. */
export function clearSessionCookieHeader(): string {
  return buildSessionCookieHeader('', { maxAgeSeconds: 0, secure: cookieIsSecure() });
}
