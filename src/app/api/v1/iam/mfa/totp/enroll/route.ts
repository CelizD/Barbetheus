import { getAppPostgresPool } from '@/adapters/postgres/client';
import { beginTotpEnrollment, resolveRequestActor } from '@/modules/iam';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const meta = { requestId, clientIp: request.headers.get('x-forwarded-for') };
    return jsonSuccess(await beginTotpEnrollment(pool, actor, meta), { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
