import { getAppPostgresPool } from '@/adapters/postgres/client';
import { guestBookingSchema, reserveGuest } from '@/modules/booking';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ slug: string }> }) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { slug } = await context.params;
    const parsed = guestBookingSchema.safeParse(await request.json().catch(() => null));
    const key = request.headers.get('idempotency-key');
    if (!parsed.success || !key || key.length < 8 || key.length > 128)
      throw new AppError('VALIDATION_ERROR');
    const result = await reserveGuest(
      getAppPostgresPool(),
      slug,
      parsed.data,
      key,
      requestId,
      request.headers.get('x-forwarded-for'),
    );
    return jsonSuccess(result.body, {
      requestId,
      status: result.status,
      headers: result.replayed ? { 'X-Idempotent-Replayed': 'true' } : {},
    });
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
