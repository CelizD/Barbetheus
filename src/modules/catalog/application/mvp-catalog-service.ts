import type { Pool, PoolClient } from 'pg';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import type { MvpServiceInput } from '../domain/mvp-catalog';

function authorize(actor: VerifiedActorContext) {
  if (
    actor.role !== 'owner' ||
    actor.apiKeyId ||
    actor.customRoleCode ||
    resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp'
  )
    throw new AppError('FORBIDDEN');
  assertAuthorized(actor, { action: 'catalog.manage', tenantId: actor.tenantId });
}
async function location(client: PoolClient, actor: VerifiedActorContext) {
  const res = await client.query<{ id: string; currency: string }>(
    "SELECT id,currency FROM core.branches WHERE tenant_id=$1 AND status='active' AND deleted_at IS NULL FOR UPDATE",
    [actor.tenantId],
  );
  const row = res.rows[0];
  if (res.rows.length !== 1 || !row || (actor.branchId && actor.branchId !== row.id))
    throw new AppError('CONFLICT');
  return row;
}
export async function listMvpCatalog(pool: Pool, actor: VerifiedActorContext) {
  authorize(actor);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const branch = await location(client, actor);
      const rows = await client.query(
        `SELECT s.id,s.name,s.description,s.category,(s.status='published' AND COALESCE(sb.enabled,false)) AS active,
         v.duration_minutes AS "durationMinutes",v.price_minor::text AS "priceMinor",v.currency,
         ARRAY(SELECT sk.resource_id FROM catalog.resource_skills sk WHERE sk.tenant_id=s.tenant_id AND sk.service_id=s.id ORDER BY sk.resource_id) AS "resourceIds"
       FROM catalog.services s JOIN catalog.service_versions v ON v.tenant_id=s.tenant_id AND v.service_id=s.id AND v.valid_to IS NULL
       LEFT JOIN catalog.service_branches sb ON sb.tenant_id=s.tenant_id AND sb.service_id=s.id AND sb.branch_id=$2
       WHERE s.tenant_id=$1 AND s.deleted_at IS NULL ORDER BY s.name,s.id`,
        [actor.tenantId, branch.id],
      );
      return {
        services: rows.rows.map((row) => ({ ...row, priceMinor: Number(row.priceMinor) })),
        currency: branch.currency,
      };
    },
  );
}
export async function saveMvpService(
  pool: Pool,
  actor: VerifiedActorContext,
  input: MvpServiceInput,
  requestId: RequestId,
) {
  authorize(actor);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const branch = await location(client, actor);
      const valid = await client.query(
        `SELECT r.id FROM core.resources r JOIN iam.staff_credentials sc ON sc.tenant_id=r.tenant_id AND sc.resource_id=r.id AND sc.branch_id=r.branch_id
       WHERE r.tenant_id=$1 AND r.branch_id=$2 AND r.id=ANY($3::uuid[]) AND r.resource_type='barber' AND r.active AND r.deleted_at IS NULL AND sc.active AND sc.role_code='barber'`,
        [actor.tenantId, branch.id, input.resourceIds],
      );
      if (valid.rowCount !== input.resourceIds.length) throw new AppError('NOT_FOUND');
      const current = await client.query<{
        id: string;
        version_number: number;
        duration_minutes: number;
        buffer_before_minutes: number;
        buffer_after_minutes: number;
        price_minor: string;
        currency: string;
        valid_from: Date;
      }>(
        `SELECT v.id,v.version_number,v.duration_minutes,v.buffer_before_minutes,v.buffer_after_minutes,v.price_minor::text,v.currency,v.valid_from
       FROM catalog.services s JOIN catalog.service_versions v ON v.tenant_id=s.tenant_id AND v.service_id=s.id AND v.valid_to IS NULL
       WHERE s.tenant_id=$1 AND s.id=$2 AND s.deleted_at IS NULL FOR UPDATE OF s,v`,
        [actor.tenantId, input.id],
      );
      const previous = current.rows[0];
      if (!previous) {
        await client.query(
          'INSERT INTO catalog.services(id,tenant_id,code,name,description,status,category) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [
            input.id,
            actor.tenantId,
            'svc-' + input.id,
            input.name,
            input.description,
            input.active ? 'published' : 'archived',
            input.category,
          ],
        );
      } else {
        await client.query(
          'UPDATE catalog.services SET name=$3,description=$4,status=$5,category=$6 WHERE tenant_id=$1 AND id=$2',
          [
            actor.tenantId,
            input.id,
            input.name,
            input.description,
            input.active ? 'published' : 'archived',
            input.category,
          ],
        );
      }
      if (
        !previous ||
        previous.duration_minutes !== input.durationMinutes ||
        Number(previous.price_minor) !== input.priceMinor ||
        previous.currency !== branch.currency
      ) {
        const effective = new Date(
          Math.max(Date.now(), previous ? previous.valid_from.getTime() + 1 : 0),
        ).toISOString();
        if (previous)
          await client.query(
            'UPDATE catalog.service_versions SET valid_to=$3 WHERE tenant_id=$1 AND id=$2',
            [actor.tenantId, previous.id, effective],
          );
        await client.query(
          'INSERT INTO catalog.service_versions(tenant_id,service_id,version_number,duration_minutes,price_minor,currency,valid_from,buffer_before_minutes,buffer_after_minutes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [
            actor.tenantId,
            input.id,
            (previous?.version_number ?? 0) + 1,
            input.durationMinutes,
            input.priceMinor,
            branch.currency,
            effective,
            previous?.buffer_before_minutes ?? 0,
            previous?.buffer_after_minutes ?? 0,
          ],
        );
      }
      await client.query(
        'INSERT INTO catalog.service_branches(tenant_id,service_id,branch_id,enabled) VALUES($1,$2,$3,$4) ON CONFLICT (tenant_id,service_id,branch_id) DO UPDATE SET enabled=EXCLUDED.enabled',
        [actor.tenantId, input.id, branch.id, input.active],
      );
      await client.query(
        'DELETE FROM catalog.resource_skills WHERE tenant_id=$1 AND service_id=$2',
        [actor.tenantId, input.id],
      );
      for (const resourceId of input.resourceIds)
        await client.query(
          'INSERT INTO catalog.resource_skills(tenant_id,service_id,resource_id) VALUES($1,$2,$3)',
          [actor.tenantId, input.id, resourceId],
        );
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'catalog.mvp.service.saved',
        targetType: 'service',
        targetId: input.id,
        outcome: 'success',
        requestId,
        metadata: { active: input.active, category: input.category },
      });
      return { id: input.id };
    },
  );
}
