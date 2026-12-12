import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { mvpCheckoutSchema, checkoutMvpAppointment } from '@/modules/sales';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const parsed = mvpCheckoutSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    const idempotencyKey = request.headers.get('idempotency-key') ?? '';
    return jsonSuccess(
      await checkoutMvpAppointment(pool, actor, parsed.data, { requestId, idempotencyKey }),
      { requestId, status: 201 },
    );
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
