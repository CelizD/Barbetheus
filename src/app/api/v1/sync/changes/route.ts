import { getAppPostgresPool } from '@/adapters/postgres/client';
import { pullSyncChanges } from '@/modules/audit';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const url = new URL(request.url);
    const cursor = url.searchParams.get('cursor');
    const rawLimit = url.searchParams.get('limit');
    const limit = rawLimit ? Number(rawLimit) : undefined;

    const result = await pullSyncChanges(pool, actor, {
      cursor,
      ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
    });

    return jsonSuccess(result, { requestId, status: 200 });
  } catch (error) {
    const response = jsonError(error, { requestId, locale });
    // OFFLINE_ARCHITECTURE.md §4: access revocation instructs immediate client purge
    if (
      error instanceof AppError &&
      (error.code === 'UNAUTHORIZED' || error.code === 'FORBIDDEN')
    ) {
      response.headers.set('X-Sync-Purge-Required', 'true');
    }
    return response;
  }
}
