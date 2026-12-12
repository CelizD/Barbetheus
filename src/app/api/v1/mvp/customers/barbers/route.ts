import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { listMvpPreferredBarbers } from '@/modules/crm';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    return jsonSuccess(await listMvpPreferredBarbers(pool, actor), { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
