import { getAppPostgresPool } from '@/adapters/postgres/client';
import {
  getTenantSubscription,
  upsertSubscriptionSchema,
  upsertTenantSubscription,
} from '@/modules/core';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const subscription = await getTenantSubscription(pool, actor);
    return jsonSuccess(subscription, { requestId, status: 200 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function PUT(request: Request) {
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

    const parsed = upsertSubscriptionSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const updated = await upsertTenantSubscription(pool, actor, parsed.data, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });
    return jsonSuccess(updated, { requestId, status: 200 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
