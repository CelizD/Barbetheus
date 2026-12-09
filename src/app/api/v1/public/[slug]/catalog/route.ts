import { getAppPostgresPool } from '@/adapters/postgres/client';
import { getPublicPortalCatalog } from '@/modules/core';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ readonly slug: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { slug } = await context.params;
    const pool = getAppPostgresPool();
    const catalog = await getPublicPortalCatalog(pool, slug);

    return jsonSuccess(catalog, {
      requestId,
      headers: {
        'Cache-Control': 'public, max-age=60, stale-while-revalidate=120',
      },
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
