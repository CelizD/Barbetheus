import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';

export const agendaQuerySchema = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((value) => {
      const ms = Date.parse(value + 'T00:00:00Z');
      return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
    })
    .optional(),
  days: z.union([z.literal(1), z.literal(7)]).default(1),
});
export async function readMvpAgenda(
  pool: Pool,
  actor: VerifiedActorContext,
  query: z.infer<typeof agendaQuerySchema>,
) {
  if (
    resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp' ||
    !['owner', 'receptionist', 'barber'].includes(actor.role) ||
    actor.apiKeyId ||
    actor.customRoleCode
  )
    throw new AppError('FORBIDDEN');
  assertAuthorized(actor, { action: 'booking.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        id: string;
        name: string;
        time_zone: string;
        local_date: string;
      }>(
        "SELECT id,name,time_zone,COALESCE($2::date,(now() AT TIME ZONE time_zone)::date)::text AS local_date FROM core.branches WHERE tenant_id=$1 AND status='active' AND deleted_at IS NULL",
        [actor.tenantId, query.date ?? null],
      );
      const b = res.rows[0];
      if (res.rows.length !== 1 || !b || (actor.branchId && actor.branchId !== b.id))
        throw new AppError('CONFLICT');
      const own = actor.role === 'barber';
      const list = await client.query(
        `SELECT a.id,a.customer_name AS "customerName",a.start_at AS "startAt",a.end_at AS "endAt",a.status,a.version,
          i.resource_id AS "resourceId",r.name AS "resourceName",i.service_id AS "serviceId",i.service_name AS "serviceName"
       FROM booking.appointments a JOIN booking.appointment_items i ON i.tenant_id=a.tenant_id AND i.appointment_id=a.id
       JOIN core.resources r ON r.tenant_id=i.tenant_id AND r.id=i.resource_id
       WHERE a.tenant_id=$1 AND a.branch_id=$2 AND a.start_at < (($3::date+$4::integer)::timestamp AT TIME ZONE $5)
         AND a.end_at > ($3::date::timestamp AT TIME ZONE $5)
         AND (NOT $6::boolean OR EXISTS(SELECT 1 FROM iam.staff_credentials sc WHERE sc.tenant_id=a.tenant_id AND sc.branch_id=a.branch_id AND sc.resource_id=i.resource_id AND sc.user_id=$7 AND sc.active AND sc.role_code='barber'))
       ORDER BY a.start_at,a.id LIMIT 1001`,
        [actor.tenantId, b.id, b.local_date, query.days, b.time_zone, own, actor.userId],
      );
      if (list.rows.length > 1000)
        throw new AppError('RULE_VIOLATION', {
          details: [{ issue: 'Too many appointments; use daily view.' }],
        });
      const services = own
        ? []
        : (
            await client.query(
              `SELECT s.id,s.name,v.duration_minutes AS "durationMinutes" FROM catalog.services s
       JOIN catalog.service_versions v ON v.tenant_id=s.tenant_id AND v.service_id=s.id AND v.valid_to IS NULL
       JOIN catalog.service_branches sb ON sb.tenant_id=s.tenant_id AND sb.service_id=s.id AND sb.branch_id=$2 AND sb.enabled
       WHERE s.tenant_id=$1 AND s.status='published' AND s.deleted_at IS NULL ORDER BY s.name`,
              [actor.tenantId, b.id],
            )
          ).rows;
      return {
        branchId: b.id,
        timeZone: b.time_zone,
        date: b.local_date,
        role: actor.role,
        appointments: list.rows,
        services,
      };
    },
  );
}
