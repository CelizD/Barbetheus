import { getAppPostgresPool } from '@/adapters/postgres/client';
import { applyLoyaltyPoints, applyLoyaltyPointsSchema } from '@/modules/crm';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { readonly params: Promise<{ readonly customerId: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { customerId } = await context.params;
    if (!uuidSchema.safeParse(customerId).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'customerId', issue: 'customerId must be a valid UUID.' }],
      });
    }

    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }

    const parsed = applyLoyaltyPointsSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const idempotencyKey = request.headers.get('idempotency-key') ?? undefined;
    const result = await applyLoyaltyPoints(pool, actor, customerId, parsed.data, {
      requestId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      clientIp: request.headers.get('x-forwarded-for'),
    });

    return jsonSuccess(result, {
      requestId,
      status: result.replayed ? 200 : 201,
      headers: result.replayed ? { 'X-Idempotent-Replayed': 'true' } : {},
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
