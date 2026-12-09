import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import { getStockLevels } from '@/modules/inventory';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonList } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const url = new URL(request.url);
    const locationId = url.searchParams.get('locationId');
    if (!locationId || !uuidSchema.safeParse(locationId).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [
          { field: 'locationId', issue: 'Query parameter locationId must be a valid UUID.' },
        ],
      });
    }

    const items = await getStockLevels(pool, actor, locationId);
    return jsonList(items, { nextCursor: null, hasMore: false }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
