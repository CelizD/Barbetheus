import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolvePublicBookingActor } from '@/modules/booking';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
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
    const mvp = resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp';
    if (mvp) await resolvePublicBookingActor(pool, slug);
    const catalog = await getPublicPortalCatalog(pool, slug);

    return jsonSuccess(catalog, {
      requestId,
      headers: {
        'Cache-Control': mvp ? 'no-store' : 'public, max-age=60, stale-while-revalidate=120',
      },
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
