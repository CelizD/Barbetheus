import { z } from 'zod';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { transitionAppointmentStatus } from '@/modules/booking';
import { resolveRequestActor } from '@/modules/iam';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
const schema = z
  .object({
    status: z.enum(['confirmed', 'checked_in', 'in_service', 'completed', 'no_show']),
    expectedVersion: z.number().int().positive(),
  })
  .strict();
export const dynamic = 'force-dynamic';
export async function POST(
  request: Request,
  context: { params: Promise<{ appointmentId: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp')
      throw new AppError('NOT_FOUND');
    const { appointmentId } = await context.params;
    if (!z.string().uuid().safeParse(appointmentId).success) throw new AppError('VALIDATION_ERROR');
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(
      await transitionAppointmentStatus(pool, actor, appointmentId, parsed.data.status, {
        requestId,
        expectedVersion: parsed.data.expectedVersion,
      }),
      { requestId },
    );
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
