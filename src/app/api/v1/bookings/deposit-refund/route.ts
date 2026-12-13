import { getAppPostgresPool } from '@/adapters/postgres/client';
import { depositProviderFromEnv } from '@/adapters/stripe/deposit-checkout';
import { depositRefundSchema, requestDepositRefund } from '@/modules/booking';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const data = depositRefundSchema.safeParse(await request.json().catch(() => null));
    if (!data.success) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(
      await requestDepositRefund(pool, actor, data.data, depositProviderFromEnv(), requestId),
      { requestId },
    );
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
