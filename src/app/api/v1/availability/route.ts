import { getAppPostgresPool } from '@/adapters/postgres/client';
import { availabilityQuerySchema, searchAvailability } from '@/modules/booking';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonList } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);

    const url = new URL(request.url);
    const parsed = availabilityQuerySchema.safeParse({
      branchId: url.searchParams.get('branchId'),
      serviceId: url.searchParams.get('serviceId'),
      date: url.searchParams.get('date'),
      resourceId: url.searchParams.get('resourceId') || undefined,
      slotIncrementMinutes: url.searchParams.get('slotIncrementMinutes')
        ? Number.parseInt(url.searchParams.get('slotIncrementMinutes')!, 10)
        : undefined,
    });

    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const slots = await searchAvailability(pool, actor, parsed.data);
    return jsonList(slots, { nextCursor: null, hasMore: false }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
