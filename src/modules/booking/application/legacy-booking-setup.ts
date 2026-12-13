import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import {
  assertAuthorized,
  assertInteractiveSession,
  type VerifiedActorContext,
} from '@/modules/iam';
import { weeklyHoursSchema } from '@/modules/core';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';

export const bookingSetupSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('hours'),
      resourceId: z.string().uuid().nullable(),
      hours: weeklyHoursSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('skills'),
      serviceId: z.string().uuid(),
      resourceIds: z.array(z.string().uuid()).max(200),
    })
    .strict(),
]);
type SetupInput = z.infer<typeof bookingSetupSchema>;
export type BookingSetup = {
  branchName: string;
  barbers: { id: string; name: string }[];
  services: { id: string; name: string; resourceIds: string[] }[];
  hours: { resourceId: string | null; dayOfWeek: number; startTime: string; endTime: string }[];
};
function authorize(actor: VerifiedActorContext) {
  assertInteractiveSession(actor);
  if (
    actor.role !== 'owner' ||
    actor.customRoleCode ||
    resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'legacy'
  )
    throw new AppError('FORBIDDEN');
  assertAuthorized(actor, { action: 'branch.manage', tenantId: actor.tenantId });
}
async function branch(
  client: PoolClient,
  actor: VerifiedActorContext,
  branchId: string,
  lock: boolean,
) {
  const result = await client.query<{ name: string }>(
    "SELECT name FROM core.branches WHERE tenant_id=$1 AND id=$2 AND status='active' AND deleted_at IS NULL" +
      (lock ? ' FOR UPDATE' : ''),
    [actor.tenantId, branchId],
  );
  if (!result.rows[0]) throw new AppError('NOT_FOUND');
  return result.rows[0];
}
async function barbers(client: PoolClient, actor: VerifiedActorContext, branchId: string) {
  return (
    await client.query<{ id: string; name: string }>(
      `SELECT r.id,r.name FROM core.resources r JOIN iam.staff_credentials sc
       ON sc.tenant_id=r.tenant_id AND sc.resource_id=r.id AND sc.branch_id=r.branch_id
      WHERE r.tenant_id=$1 AND r.branch_id=$2 AND r.resource_type='barber' AND r.active AND r.deleted_at IS NULL AND sc.active AND sc.role_code='barber'
      ORDER BY r.name,r.id`,
      [actor.tenantId, branchId],
    )
  ).rows;
}
export async function readBookingSetup(
  pool: Pool,
  actor: VerifiedActorContext,
  branchId: string,
): Promise<BookingSetup> {
  authorize(actor);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const location = await branch(client, actor, branchId, false);
      const people = await barbers(client, actor, branchId);
      const svc = await client.query<BookingSetup['services'][number]>(
        `SELECT s.id,s.name,
        ARRAY(SELECT sk.resource_id FROM catalog.resource_skills sk JOIN core.resources r ON r.tenant_id=sk.tenant_id AND r.id=sk.resource_id
          WHERE sk.tenant_id=s.tenant_id AND sk.service_id=s.id AND r.branch_id=$2 ORDER BY sk.resource_id) AS "resourceIds"
      FROM catalog.services s JOIN catalog.service_branches sb ON sb.tenant_id=s.tenant_id AND sb.service_id=s.id AND sb.branch_id=$2 AND sb.enabled
      WHERE s.tenant_id=$1 AND s.status='published' AND s.deleted_at IS NULL ORDER BY s.name,s.id`,
        [actor.tenantId, branchId],
      );
      const hours = await client.query<BookingSetup['hours'][number]>(
        `SELECT resource_id AS "resourceId",day_of_week AS "dayOfWeek",to_char(start_time,'HH24:MI') AS "startTime",to_char(end_time,'HH24:MI') AS "endTime"
      FROM core.business_hours WHERE tenant_id=$1 AND branch_id=$2 ORDER BY day_of_week,start_time`,
        [actor.tenantId, branchId],
      );
      return { branchName: location.name, barbers: people, services: svc.rows, hours: hours.rows };
    },
  );
}
export async function writeBookingSetup(
  pool: Pool,
  actor: VerifiedActorContext,
  branchId: string,
  input: SetupInput,
  requestId: RequestId,
) {
  authorize(actor);
  if (input.action === 'skills')
    assertAuthorized(actor, { action: 'catalog.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      await branch(client, actor, branchId, true);
      const allowed = new Set((await barbers(client, actor, branchId)).map((person) => person.id));
      if (input.action === 'hours') {
        if (input.resourceId && !allowed.has(input.resourceId)) throw new AppError('NOT_FOUND');
        await client.query(
          'DELETE FROM core.business_hours WHERE tenant_id=$1 AND branch_id=$2 AND resource_id IS NOT DISTINCT FROM $3::uuid',
          [actor.tenantId, branchId, input.resourceId],
        );
        for (const hour of input.hours)
          await client.query(
            'INSERT INTO core.business_hours(tenant_id,branch_id,resource_id,day_of_week,start_time,end_time) VALUES($1,$2,$3,$4,$5::time,$6::time)',
            [
              actor.tenantId,
              branchId,
              input.resourceId,
              hour.dayOfWeek,
              hour.startTime,
              hour.endTime,
            ],
          );
      } else {
        if (
          input.resourceIds.some((id) => !allowed.has(id)) ||
          new Set(input.resourceIds).size !== input.resourceIds.length
        )
          throw new AppError('VALIDATION_ERROR');
        const svc = await client.query(
          `SELECT s.id FROM catalog.services s JOIN catalog.service_branches sb ON sb.tenant_id=s.tenant_id AND sb.service_id=s.id AND sb.branch_id=$2 AND sb.enabled
        WHERE s.tenant_id=$1 AND s.id=$3 AND s.status='published' AND s.deleted_at IS NULL FOR SHARE OF s,sb`,
          [actor.tenantId, branchId, input.serviceId],
        );
        if (svc.rowCount !== 1) throw new AppError('NOT_FOUND');
        await client.query(
          `DELETE FROM catalog.resource_skills sk USING core.resources r WHERE sk.tenant_id=$1 AND sk.service_id=$3 AND r.tenant_id=sk.tenant_id AND r.id=sk.resource_id AND r.branch_id=$2`,
          [actor.tenantId, branchId, input.serviceId],
        );
        for (const resourceId of input.resourceIds)
          await client.query(
            'INSERT INTO catalog.resource_skills(tenant_id,resource_id,service_id) VALUES($1,$2,$3)',
            [actor.tenantId, resourceId, input.serviceId],
          );
      }
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'booking.setup.' + input.action,
        targetType: 'branch',
        targetId: branchId,
        outcome: 'success',
        requestId,
        clientIp: null,
        metadata: { action: input.action },
      });
      return { saved: true };
    },
  );
}
