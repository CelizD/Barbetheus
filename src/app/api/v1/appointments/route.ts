import { getAppPostgresPool } from '@/adapters/postgres/client';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { confirmAppointment, confirmAppointmentSchema } from '@/modules/booking';
import { assertAuthorized, resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    assertAuthorized(actor, { action: 'booking.read', tenantId: actor.tenantId });

    const appointments = await withTenantTransaction(
      pool,
      { tenantId: actor.tenantId, userId: actor.userId },
      async (client) => {
        const res = await client.query<{
          readonly id: string;
          readonly start_at: Date | string;
          readonly end_at: Date | string;
          readonly customer_name: string;
          readonly status: string;
          readonly version: number;
        }>(
          `SELECT id, start_at, end_at, customer_name, status, version
           FROM booking.appointments
           ORDER BY start_at ASC
           LIMIT 100`,
        );
        return res.rows.map((row) => ({
          id: row.id,
          startAt: row.start_at instanceof Date ? row.start_at.toISOString() : String(row.start_at),
          endAt: row.end_at instanceof Date ? row.end_at.toISOString() : String(row.end_at),
          customerName: row.customer_name,
          status: row.status,
          version: Number(row.version),
        }));
      },
    );

    return jsonSuccess({ appointments }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function POST(request: Request) {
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

    const parsed = confirmAppointmentSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const idempotencyKey = request.headers.get('idempotency-key') ?? undefined;
    const result = await confirmAppointment(pool, actor, parsed.data, {
      requestId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      clientIp: request.headers.get('x-forwarded-for'),
    });

    return jsonSuccess(result.body, {
      requestId,
      status: result.status,
      headers: result.replayed ? { 'X-Idempotent-Replayed': 'true' } : {},
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
