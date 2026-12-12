import { getAppPostgresPool } from '@/adapters/postgres/client';
import { regenerateRecoveryCodes, resolveRequestActor } from '@/modules/iam';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

/** Replaces all recovery codes; needs a verified MFA session and a recent password re-entry. */
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const result = await regenerateRecoveryCodes(pool, actor, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });
    return jsonSuccess(result, { requestId, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
