import { getAppPostgresPool } from '@/adapters/postgres/client';
import { listRankedBarberProfiles } from '@/modules/catalog/application/barber-profiles-service';
import { resolveRequestActor } from '@/modules/iam';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const url = new URL(request.url);
    const branchId = url.searchParams.get('branchId') ?? undefined;
    const ranking = await listRankedBarberProfiles(pool, actor, branchId);
    return jsonSuccess({ ranking }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
