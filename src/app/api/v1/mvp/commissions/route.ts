import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import {
  mvpCommissionRateSchema,
  mvpCommissionMonthSchema,
  readMvpCommissions,
  setMvpCommissionRate,
} from '@/modules/commission';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const parsed = mvpCommissionMonthSchema
      .optional()
      .safeParse(new URL(request.url).searchParams.get('month') ?? undefined);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(await readMvpCommissions(pool, actor, parsed.data), { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
export async function PUT(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const parsed = mvpCommissionRateSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    const idempotencyKey = request.headers.get('idempotency-key') ?? '';
    return jsonSuccess(
      await setMvpCommissionRate(pool, actor, parsed.data, { requestId, idempotencyKey }),
      { requestId },
    );
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
