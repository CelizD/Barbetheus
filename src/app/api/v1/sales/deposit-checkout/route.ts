import { getAppPostgresPool } from '@/adapters/postgres/client';
import { depositProviderFromEnv } from '@/adapters/stripe/deposit-checkout';
import { resolveRequestActor } from '@/modules/iam';
import { createDepositSale, depositSaleSchema } from '@/modules/sales';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const input = depositSaleSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) throw new AppError('VALIDATION_ERROR');
    const result = await createDepositSale(
      pool,
      actor,
      input.data,
      depositProviderFromEnv(),
      requestId,
    );
    return jsonSuccess(result, { requestId, status: result.replayed ? 200 : 201 });
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
