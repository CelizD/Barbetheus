import type { Pool, PoolClient } from 'pg';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import type { MvpSettingsInput } from '../domain/mvp-settings';

function authorize(actor: VerifiedActorContext) {
  if (
    actor.role !== 'owner' ||
    actor.apiKeyId ||
    actor.customRoleCode ||
    resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp'
  )
    throw new AppError('FORBIDDEN');
  assertAuthorized(actor, { action: 'branch.manage', tenantId: actor.tenantId });
}
async function lockLocation(client: PoolClient, actor: VerifiedActorContext) {
  const result = await client.query<{ id: string; currency: string; time_zone: string }>(
    "SELECT id, currency, time_zone FROM core.branches WHERE tenant_id=$1 AND status='active' AND deleted_at IS NULL FOR UPDATE",
    [actor.tenantId],
  );
  const row = result.rows[0];
  if (result.rows.length !== 1 || !row || (actor.branchId && actor.branchId !== row.id))
    throw new AppError('CONFLICT');
  return row;
}
async function requireBarber(
  client: PoolClient,
  actor: VerifiedActorContext,
  branchId: string,
  resourceId: string | null,
) {
  if (!resourceId) return;
  const found = await client.query(
    "SELECT r.id FROM core.resources r JOIN iam.staff_credentials s ON s.tenant_id=r.tenant_id AND s.resource_id=r.id AND s.branch_id=r.branch_id WHERE r.tenant_id=$1 AND r.branch_id=$2 AND r.id=$3 AND r.resource_type='barber' AND r.active AND r.deleted_at IS NULL AND s.active AND s.role_code='barber'",
    [actor.tenantId, branchId, resourceId],
  );
  if (found.rowCount !== 1) throw new AppError('NOT_FOUND');
}
export async function readMvpSettings(pool: Pool, actor: VerifiedActorContext) {
  authorize(actor);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const branch = await lockLocation(client, actor);
      const profile = await client.query(
        `SELECT t.slug, p.display_name AS "name", p.contact_phone AS phone, p.contact_address AS address,
        COALESCE(p.logo_url,'') AS "logoUrl", p.booking_policy_text AS "cancellationPolicy", p.no_show_policy_text AS "noShowPolicy",p.public_enabled AS "publicEnabled"
       FROM iam.tenants t JOIN core.portal_branding p ON p.tenant_id=t.id WHERE t.id=$1`,
        [actor.tenantId],
      );
      if (!profile.rows[0]) throw new AppError('NOT_FOUND');
      const hours = await client.query(
        `SELECT resource_id AS "resourceId", day_of_week AS "dayOfWeek", to_char(start_time,'HH24:MI') AS "startTime", to_char(end_time,'HH24:MI') AS "endTime"
       FROM core.business_hours WHERE tenant_id=$1 AND branch_id=$2 ORDER BY resource_id,day_of_week,start_time`,
        [actor.tenantId, branch.id],
      );
      const closures = await client.query(
        `SELECT id, resource_id AS "resourceId", (start_at AT TIME ZONE $3)::date::text AS date, start_at AS "startAt", end_at AS "endAt", reason
       FROM core.closures WHERE tenant_id=$1 AND branch_id=$2 ORDER BY start_at,id`,
        [actor.tenantId, branch.id, branch.time_zone],
      );
      const barbers = await client.query(
        `SELECT r.id,r.name FROM core.resources r JOIN iam.staff_credentials s ON s.tenant_id=r.tenant_id AND s.resource_id=r.id AND s.branch_id=r.branch_id
       WHERE r.tenant_id=$1 AND r.branch_id=$2 AND r.active AND r.deleted_at IS NULL AND r.resource_type='barber' AND s.active AND s.role_code='barber' ORDER BY r.name,r.id`,
        [actor.tenantId, branch.id],
      );
      return {
        branchId: branch.id,
        profile: { ...profile.rows[0], currency: branch.currency, timeZone: branch.time_zone },
        hours: hours.rows,
        closures: closures.rows,
        barbers: barbers.rows,
      };
    },
  );
}
export async function writeMvpSettings(
  pool: Pool,
  actor: VerifiedActorContext,
  input: MvpSettingsInput,
  requestId: RequestId,
) {
  authorize(actor);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const branch = await lockLocation(client, actor);
      if (input.action === 'profile') {
        if (branch.currency !== input.currency) {
          const existing = await client.query(
            'SELECT id FROM catalog.services WHERE tenant_id=$1 LIMIT 1',
            [actor.tenantId],
          );
          if (existing.rowCount)
            throw new AppError('CONFLICT', {
              details: [{ issue: 'Currency cannot change after catalog creation.' }],
            });
        }
        await client.query('UPDATE iam.tenants SET name=$2 WHERE id=$1', [
          actor.tenantId,
          input.name,
        ]);
        await client.query(
          'UPDATE core.branches SET name=$3,time_zone=$4,currency=$5 WHERE tenant_id=$1 AND id=$2',
          [actor.tenantId, branch.id, input.name, input.timeZone, input.currency],
        );
        await client.query(
          "UPDATE core.portal_branding SET display_name=$2,contact_phone=$3,contact_address=$4,logo_url=NULLIF($5,''),booking_policy_text=$6,no_show_policy_text=$7 WHERE tenant_id=$1",
          [
            actor.tenantId,
            input.name,
            input.phone,
            input.address,
            input.logoUrl,
            input.cancellationPolicy,
            input.noShowPolicy,
          ],
        );
      } else if (input.action === 'hours') {
        await requireBarber(client, actor, branch.id, input.resourceId);
        await client.query(
          'DELETE FROM core.business_hours WHERE tenant_id=$1 AND branch_id=$2 AND resource_id IS NOT DISTINCT FROM $3::uuid',
          [actor.tenantId, branch.id, input.resourceId],
        );
        for (const hour of input.hours)
          await client.query(
            'INSERT INTO core.business_hours(tenant_id,branch_id,resource_id,day_of_week,start_time,end_time) VALUES($1,$2,$3,$4,$5::time,$6::time)',
            [
              actor.tenantId,
              branch.id,
              input.resourceId,
              hour.dayOfWeek,
              hour.startTime,
              hour.endTime,
            ],
          );
      } else if (input.action === 'closure') {
        await requireBarber(client, actor, branch.id, input.resourceId);
        await client.query(
          `INSERT INTO core.closures(id,tenant_id,branch_id,resource_id,start_at,end_at,reason)
         VALUES($1,$2,$3,$4,($5::date::timestamp AT TIME ZONE $6),((($5::date+1)::timestamp) AT TIME ZONE $6),$7)
         ON CONFLICT (id) DO UPDATE SET resource_id=EXCLUDED.resource_id,start_at=EXCLUDED.start_at,end_at=EXCLUDED.end_at,reason=EXCLUDED.reason
         WHERE core.closures.tenant_id=EXCLUDED.tenant_id AND core.closures.branch_id=EXCLUDED.branch_id`,
          [
            input.id,
            actor.tenantId,
            branch.id,
            input.resourceId,
            input.date,
            branch.time_zone,
            input.reason,
          ],
        );
      } else if (input.action === 'public_booking') {
        await client.query('UPDATE core.portal_branding SET public_enabled=$2 WHERE tenant_id=$1', [
          actor.tenantId,
          input.enabled,
        ]);
      } else {
        await client.query(
          'DELETE FROM core.closures WHERE tenant_id=$1 AND branch_id=$2 AND id=$3',
          [actor.tenantId, branch.id, input.id],
        );
      }
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'core.mvp.' + input.action,
        targetType: 'branch',
        targetId: branch.id,
        outcome: 'success',
        requestId,
        metadata: { action: input.action },
      });
      return { saved: true };
    },
  );
}
