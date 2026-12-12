import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import { revokeSessionById } from '@/modules/iam/application/wave4-security-service';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { clearSessionCookieHeader } from '@/shared/http/session-transport';

export const dynamic = 'force-dynamic';

/**
 * Ends the CURRENT session: revokes it server-side and expires the HttpOnly cookie. Always clears
 * the cookie, even when the session was already invalid, so a stale browser can never get stuck.
 */
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    let revoked = false;
    try {
      const actor = await resolveRequestActor(pool, request);
      await revokeSessionById(pool, actor, actor.sessionId);
      revoked = true;
    } catch {
      // Expired/unknown session or an API-key caller: nothing to revoke, still clear the cookie.
    }
    const response = jsonSuccess({ revoked }, { requestId });
    response.headers.append('Set-Cookie', clearSessionCookieHeader());
    return response;
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
