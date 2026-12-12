import { getAppPostgresPool } from '@/adapters/postgres/client';
import { listPlatformTenantAudit, resolveRequestActor } from '@/modules/iam';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp')
      throw new AppError('NOT_FOUND');
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const tenantId = uuidSchema.safeParse(new URL(request.url).searchParams.get('tenantId'));
    if (!tenantId.success) throw new AppError('VALIDATION_ERROR');
    const items = await listPlatformTenantAudit(
      pool,
      actor,
      tenantId.data,
      process.env.BARBETHEUS_PLATFORM_ADMIN_USER_IDS,
    );
    return jsonSuccess({ items }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
