import { getAppPostgresPool } from '@/adapters/postgres/client';
import { createBusinessHour, createBusinessHourSchema, listBusinessHours } from '@/modules/core';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonList, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ readonly branchId: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { branchId } = await context.params;
    if (!uuidSchema.safeParse(branchId).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'branchId', issue: 'branchId must be a valid UUID.' }],
      });
    }
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const items = await listBusinessHours(pool, actor, branchId);
    return jsonList(items, { nextCursor: null, hasMore: false }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function POST(
  request: Request,
  context: { readonly params: Promise<{ readonly branchId: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { branchId } = await context.params;
    if (!uuidSchema.safeParse(branchId).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'branchId', issue: 'branchId must be a valid UUID.' }],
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

    const parsed = createBusinessHourSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const created = await createBusinessHour(pool, actor, branchId, parsed.data, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });
    return jsonSuccess(created, { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
