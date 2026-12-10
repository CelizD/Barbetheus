import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import {
  deactivatePushSubscription,
  registerPushSubscriptionSchema,
  unregisterPushSubscriptionSchema,
  upsertPushSubscription,
} from '@/modules/messaging';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }

    const parsed = registerPushSubscriptionSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const sub = await upsertPushSubscription(pool, actor, parsed.data, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });
    return jsonSuccess(sub, { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function DELETE(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }

    const parsed = unregisterPushSubscriptionSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const result = await deactivatePushSubscription(pool, actor, parsed.data.endpoint);
    return jsonSuccess(result, { requestId, status: 200 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
