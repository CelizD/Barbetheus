import { getAppPostgresPool } from '@/adapters/postgres/client';
import {
  buildClearedSessionCookieHeader,
  clientIpFromHeaders,
  confirmPasswordReset,
  isValidCsrfOrigin,
  passwordResetConfirmSchema,
} from '@/modules/iam';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const env = getServerEnv();
    if (!isValidCsrfOrigin(request, env.NEXT_PUBLIC_APP_URL)) {
      throw new AppError('FORBIDDEN', {
        details: [{ field: 'origin', issue: 'Invalid or missing CSRF origin.' }],
      });
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }
    const parsed = passwordResetConfirmSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    const result = await confirmPasswordReset(getAppPostgresPool(), parsed.data, {
      requestId,
      clientIp: clientIpFromHeaders(request.headers),
    });
    // Every session was revoked: drop this browser's cookie as well.
    return jsonSuccess(result, {
      requestId,
      headers: {
        'Set-Cookie': buildClearedSessionCookieHeader({
          secure: env.NEXT_PUBLIC_APP_URL.startsWith('https://'),
        }),
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
