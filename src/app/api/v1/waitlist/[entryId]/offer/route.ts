import { getAppPostgresPool } from '@/adapters/postgres/client';
import { offerWaitlistSlot, offerWaitlistSlotSchema } from '@/modules/booking';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { readonly params: Promise<{ readonly entryId: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { entryId } = await context.params;
    if (!uuidSchema.safeParse(entryId).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'entryId', issue: 'entryId must be a valid UUID.' }],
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

    const parsed = offerWaitlistSlotSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const offered = await offerWaitlistSlot(pool, actor, entryId, parsed.data, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });
    return jsonSuccess(offered, { requestId, status: 200 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
