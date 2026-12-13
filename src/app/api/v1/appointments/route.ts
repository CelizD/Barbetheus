import { getAppPostgresPool } from '@/adapters/postgres/client';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { confirmAppointment, confirmAppointmentSchema } from '@/modules/booking';
import { assertAuthorized, resolveRequestActor } from '@/modules/iam';
import { parseBranchId, uuidSchema } from '@/shared/kernel/ids';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const query = new URL(request.url).searchParams;
    const requestedBranch = query.get('branchId');
    if (actor.role === 'customer') throw new AppError('FORBIDDEN');
    const scoped = ['manager', 'receptionist', 'barber'].includes(actor.role);
    if (scoped && !actor.branchId) throw new AppError('FORBIDDEN');
    if (requestedBranch !== null && !uuidSchema.safeParse(requestedBranch).success)
      throw new AppError('VALIDATION_ERROR');
    const branchId = requestedBranch
      ? parseBranchId(requestedBranch)
      : scoped
        ? actor.branchId
        : undefined;
    assertAuthorized(actor, {
      action: 'booking.read',
      tenantId: actor.tenantId,
      ...(branchId ? { branchId } : {}),
    });

    const ownAgenda = actor.role === 'barber';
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
          `SELECT a.id, a.start_at, a.end_at, a.customer_name, a.status, a.version
           FROM booking.appointments a
           WHERE a.tenant_id = $1 AND ($4::uuid IS NULL OR a.branch_id = $4) AND (NOT $5::boolean OR a.end_at >= now()) AND (NOT $2::boolean OR EXISTS (
             SELECT 1 FROM booking.appointment_items i
             JOIN iam.staff_credentials sc ON sc.tenant_id = i.tenant_id AND sc.resource_id = i.resource_id
             WHERE i.tenant_id = a.tenant_id AND i.appointment_id = a.id
               AND sc.user_id = $3 AND sc.active AND sc.role_code = 'barber' AND sc.branch_id = a.branch_id
           ))
           ORDER BY a.start_at ASC
           LIMIT 100`,
          [
            actor.tenantId,
            ownAgenda,
            actor.userId,
            branchId ?? null,
            query.get('upcoming') === 'true',
          ],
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
