import { getAppPostgresPool } from '@/adapters/postgres/client';
import { listPublicMarketplaceShops } from '@/modules/core/application/marketplace-service';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const url = new URL(request.url);
    const q = url.searchParams.get('q') ?? '';
    const pool = getAppPostgresPool();
    const items = await listPublicMarketplaceShops(pool, q);
    return jsonSuccess({ items }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
