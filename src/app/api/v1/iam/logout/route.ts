import { getAppPostgresPool } from '@/adapters/postgres/client';
import {
  buildClearedSessionCookieHeader,
  extractSessionToken,
  isValidCsrfOrigin,
  logoutSchema,
  revokeSessionByToken,
} from '@/modules/iam';
import { clientIpFromHeaders } from '@/modules/iam';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

/**
 * Ends the caller's session (or every session of the user with scope "all") and clears the cookie.
 * Idempotent and safe to call with an already-dead token.
 */
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const env = getServerEnv();
    if (!isValidCsrfOrigin(request, env.NEXT_PUBLIC_APP_URL)) {
      throw new AppError('FORBIDDEN', {
        details: [{ field: 'origin', issue: 'Invalid or missing CSRF origin.' }],
      });
    }

    let body: unknown = undefined;
    const text = await request.text();
    if (text.trim().length > 0) {
      try {
        body = JSON.parse(text);
      } catch {
        throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
      }
    }
    const parsed = logoutSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const token = extractSessionToken(request);
    const result = token
      ? await revokeSessionByToken(getAppPostgresPool(), token, parsed.data, {
          requestId,
          clientIp: clientIpFromHeaders(request.headers),
        })
      : { revokedCount: 0 };

    return jsonSuccess(result, {
      requestId,
      headers: {
        'Set-Cookie': buildClearedSessionCookieHeader({
          secure: env.NEXT_PUBLIC_APP_URL.startsWith('https://'),
        }),
      },
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
