import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import { revokeSessionById } from '@/modules/iam/application/wave4-security-service';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { clearSessionCookieHeader } from '@/shared/http/session-transport';

export const dynamic = 'force-dynamic';

/**
 * Ends the current session. Clear the cookie on success or a proven inactive session.
 * Never report success for a CSRF rejection or a failed database revocation.
 */
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    let revoked = false;
    try {
      const actor = await resolveRequestActor(pool, request);
      try {
        await revokeSessionById(pool, actor, actor.sessionId);
        revoked = true;
      } catch (error) {
        // Concurrent revocation of the same authenticated session is safe and idempotent.
        if (!(error instanceof AppError) || error.code !== 'NOT_FOUND') throw error;
      }
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'UNAUTHORIZED') throw error;
    }
    const response = jsonSuccess({ revoked }, { requestId });
    response.headers.append('Set-Cookie', clearSessionCookieHeader());
    return response;
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
