import { getAppPostgresPool } from '@/adapters/postgres/client';
import { cancelAppointmentSchema, transitionAppointmentStatus } from '@/modules/booking';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { readonly params: Promise<{ readonly appointmentId: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { appointmentId } = await context.params;
    if (!uuidSchema.safeParse(appointmentId).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'appointmentId', issue: 'appointmentId must be a valid UUID.' }],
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

    const parsed = cancelAppointmentSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const updated = await transitionAppointmentStatus(pool, actor, appointmentId, 'cancelled', {
      requestId,
      reason: parsed.data.reason,
      ...(parsed.data.expectedVersion !== undefined
        ? { expectedVersion: parsed.data.expectedVersion }
        : {}),
      clientIp: request.headers.get('x-forwarded-for'),
    });
    return jsonSuccess(updated, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
