import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import { createInventorySetup, inventorySetupSchema } from '@/modules/inventory';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'legacy')
      throw new AppError('NOT_FOUND');
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const input = inventorySetupSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(await createInventorySetup(pool, actor, input.data, requestId), {
      requestId,
      status: 201,
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
