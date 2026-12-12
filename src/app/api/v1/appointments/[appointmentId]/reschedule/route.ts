import { getAppPostgresPool } from '@/adapters/postgres/client';
import { rescheduleAppointment, rescheduleAppointmentSchema } from '@/modules/booking';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

function parseIfMatchVersion(header: string | null): number | undefined {
  if (!header) return undefined;
  const match = header.trim().match(/^"?v?(\d+)"?$/);
  if (!match?.[1]) return undefined;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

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

    const parsed = rescheduleAppointmentSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    // If-Match is mandatory: a stale client must not move an appointment someone else changed (BR-015).
    const expectedVersion = parseIfMatchVersion(request.headers.get('if-match'));
    if (expectedVersion === undefined) {
      throw new AppError('VALIDATION_ERROR', {
        details: [
          { field: 'If-Match', issue: 'A valid If-Match appointment version is required.' },
        ],
      });
    }

    const updated = await rescheduleAppointment(
      pool,
      actor,
      appointmentId,
      { ...parsed.data, expectedVersion },
      {
        requestId,
        clientIp: request.headers.get('x-forwarded-for'),
      },
    );
    return jsonSuccess(updated, { requestId, headers: { ETag: `"${updated.version}"` } });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
