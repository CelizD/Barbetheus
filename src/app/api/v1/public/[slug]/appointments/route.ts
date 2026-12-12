import { getAppPostgresPool } from '@/adapters/postgres/client';
import { createPublicBooking, publicBookingSchema } from '@/modules/booking';
import { clientIpFromHeaders } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { readonly params: Promise<{ readonly slug: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { slug } = await context.params;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }
    const parsed = publicBookingSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const idempotencyKey = request.headers.get('idempotency-key') ?? undefined;
    const result = await createPublicBooking(getAppPostgresPool(), slug, parsed.data, {
      requestId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      clientIp: clientIpFromHeaders(request.headers),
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
