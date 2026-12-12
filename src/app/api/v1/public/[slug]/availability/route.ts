import { getAppPostgresPool } from '@/adapters/postgres/client';
import { listPublicAvailability, publicAvailabilityQuerySchema } from '@/modules/booking';
import { clientIpFromHeaders } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonList } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ readonly slug: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { slug } = await context.params;
    const url = new URL(request.url);
    const increment = url.searchParams.get('slotIncrementMinutes');
    const parsed = publicAvailabilityQuerySchema.safeParse({
      branchId: url.searchParams.get('branchId'),
      serviceId: url.searchParams.get('serviceId'),
      date: url.searchParams.get('date'),
      resourceId: url.searchParams.get('resourceId') || undefined,
      slotIncrementMinutes: increment ? Number.parseInt(increment, 10) : undefined,
    });
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const slots = await listPublicAvailability(getAppPostgresPool(), slug, parsed.data, {
      clientIp: clientIpFromHeaders(request.headers),
    });
    return jsonList(slots, { nextCursor: null, hasMore: false }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
