import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import type { CurrencyCode } from '@/shared/kernel/money';
import { computeCommission } from '../domain/engine';

export const mvpCommissionRateSchema = z
  .object({
    resourceId: z.string().uuid(),
    rateBps: z.number().int().min(0).max(10000),
    expectedVersion: z.number().int().min(0),
  })
  .strict();
export const mvpCommissionMonthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
  .refine((value) => Number(value.slice(0, 4)) >= 2000 && Number(value.slice(0, 4)) <= 2100);
type Actor = VerifiedActorContext;
type Plan = {
  id: string;
  version_number: number;
  rate_bps: number;
  currency: CurrencyCode;
  valid_from: Date;
};
function authorize(actor: Actor, write = false) {
  if (
    resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp' ||
    actor.apiKeyId ||
    actor.customRoleCode ||
    !(write ? actor.role === 'owner' : ['owner', 'barber'].includes(actor.role))
  )
    throw new AppError('FORBIDDEN');
  assertAuthorized(actor, {
    action: write ? 'commission.manage' : 'commission.read',
    tenantId: actor.tenantId,
  });
}
async function branch(client: PoolClient, actor: Actor, lock = false) {
  const result = await client.query<{
    id: string;
    currency: CurrencyCode;
    time_zone: string;
    month: string;
  }>(
    `SELECT id,currency,time_zone,to_char(now() AT TIME ZONE time_zone,'YYYY-MM') AS month
    FROM core.branches WHERE tenant_id=$1 AND status='active' AND deleted_at IS NULL ${lock ? 'FOR UPDATE' : ''}`,
    [actor.tenantId],
  );
  const row = result.rows[0];
  if (result.rows.length !== 1 || !row || (actor.branchId && actor.branchId !== row.id))
    throw new AppError('CONFLICT');
  return row;
}
async function latestPlan(client: PoolClient, tenantId: string, resourceId: string) {
  return (
    await client.query<Plan>(
      `SELECT v.id,v.version_number,v.rate_bps,v.currency,v.valid_from FROM commission.plans p
    JOIN commission.plan_versions v ON v.tenant_id=p.tenant_id AND v.plan_id=p.id
    WHERE p.tenant_id=$1 AND p.code=$2 AND p.scope_type='resource' AND p.resource_id=$3 AND p.status='active'
      AND v.status='published' AND v.formula_type='percentage' AND v.base_type='gross' AND v.valid_from<=clock_timestamp() AND (v.valid_to IS NULL OR v.valid_to>clock_timestamp())
    ORDER BY v.version_number DESC LIMIT 1`,
      [tenantId, 'mvp-' + resourceId, resourceId],
    )
  ).rows[0];
}

/** A paid line gives exactly one pending estimate. Rate version is frozen, tips excluded. */
export async function recordMvpCommission(
  client: PoolClient,
  actor: Actor,
  input: {
    saleId: string;
    saleLineId: string;
    resourceId: string;
    currency: CurrencyCode;
    baseMinor: number;
    tipMinor: number;
  },
) {
  const plan = await latestPlan(client, actor.tenantId, input.resourceId);
  if (!plan || plan.currency !== input.currency)
    throw new AppError('RULE_VIOLATION', {
      details: [
        {
          issue:
            'Owner must configure a commission rate (including zero) for this barber and currency.',
        },
      ],
    });
  const result = computeCommission({
    plan: {
      planVersionId: plan.id,
      scopeType: 'resource',
      priority: 0,
      validFromMs: plan.valid_from.getTime(),
      baseType: 'gross',
      formulaType: 'percentage',
      rateBps: plan.rate_bps,
      fixedMinor: 0,
      tiers: [],
      currency: plan.currency,
    },
    quantity: 1,
    grossMinor: input.baseMinor,
    netOfDiscountMinor: input.baseMinor,
    netOfTaxMinor: input.baseMinor,
  });
  await client.query(
    `INSERT INTO commission.calculations(tenant_id,sale_id,sale_line_id,beneficiary_resource_id,plan_version_id,share_bps,base_minor,commission_minor,currency,status,explanation_json,idempotency_key,mvp_calculation)
    VALUES($1,$2,$3,$4,$5,10000,$6,$7,$8,'pending',$9::jsonb,$10,true)`,
    [
      actor.tenantId,
      input.saleId,
      input.saleLineId,
      input.resourceId,
      plan.id,
      result.baseMinor,
      result.commissionMinor,
      input.currency,
      JSON.stringify({ ...result.explanation, tipMinor: input.tipMinor }),
      'mvp-commission:' + input.saleLineId,
    ],
  );
  return result.commissionMinor;
}

export async function setMvpCommissionRate(
  pool: Pool,
  actor: Actor,
  input: z.infer<typeof mvpCommissionRateSchema>,
  meta: { requestId: RequestId; idempotencyKey: string },
) {
  authorize(actor, true);
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(meta.idempotencyKey)) throw new AppError('VALIDATION_ERROR');
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const b = await branch(client, actor, true);
      const endpoint = 'mvp.commission.rate:' + input.resourceId;
      const payloadHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      const prior = (
        await client.query<{
          payload_hash: string;
          response_body: { version: number; rateBps: number };
        }>(
          'SELECT payload_hash,response_body FROM audit.idempotency_keys WHERE tenant_id=$1 AND actor_user_id=$2 AND endpoint=$3 AND idempotency_key=$4',
          [actor.tenantId, actor.userId, endpoint, meta.idempotencyKey],
        )
      ).rows[0];
      if (prior) {
        if (prior.payload_hash !== payloadHash) throw new AppError('IDEMPOTENCY_MISMATCH');
        return prior.response_body;
      }
      const barber = await client.query(
        `SELECT sc.resource_id FROM iam.staff_credentials sc JOIN core.resources r ON r.tenant_id=sc.tenant_id AND r.id=sc.resource_id
      WHERE sc.tenant_id=$1 AND sc.branch_id=$2 AND sc.resource_id=$3 AND sc.role_code='barber' AND sc.active AND r.active AND r.deleted_at IS NULL`,
        [actor.tenantId, b.id, input.resourceId],
      );
      if (!barber.rowCount) throw new AppError('NOT_FOUND');
      let p = (
        await client.query<{ id: string }>(
          "SELECT id FROM commission.plans WHERE tenant_id=$1 AND code=$2 AND scope_type='resource' AND resource_id=$3 AND status='active' FOR UPDATE",
          [actor.tenantId, 'mvp-' + input.resourceId, input.resourceId],
        )
      ).rows[0];
      if (!p) {
        if (input.expectedVersion !== 0) throw new AppError('CONFLICT');
        p = (
          await client.query<{ id: string }>(
            "INSERT INTO commission.plans(tenant_id,code,name,scope_type,branch_id,resource_id) VALUES($1,$2,'Comisión barbería MVP','resource',$3,$4) RETURNING id",
            [actor.tenantId, 'mvp-' + input.resourceId, b.id, input.resourceId],
          )
        ).rows[0];
      }
      if (!p) throw new AppError('INTERNAL_ERROR');
      const last =
        (
          await client.query<{ version: number }>(
            'SELECT coalesce(max(version_number),0)::int AS version FROM commission.plan_versions WHERE tenant_id=$1 AND plan_id=$2',
            [actor.tenantId, p.id],
          )
        ).rows[0]?.version ?? 0;
      if (last !== input.expectedVersion) throw new AppError('CONFLICT');
      // Published versions are append-only; explicit precedence is the highest version number.
      await client.query(
        `INSERT INTO commission.plan_versions(tenant_id,plan_id,version_number,base_type,formula_type,rate_bps,currency,valid_from)
      VALUES($1,$2,$3,'gross','percentage',$4,$5,clock_timestamp())`,
        [actor.tenantId, p.id, last + 1, input.rateBps, b.currency],
      );
      const response = { version: last + 1, rateBps: input.rateBps };
      await client.query(
        `INSERT INTO audit.idempotency_keys(tenant_id,actor_user_id,endpoint,idempotency_key,payload_hash,response_status,response_body,expires_at)
      VALUES($1,$2,$3,$4,$5,200,$6::jsonb,now()+interval '24 hours')`,
        [
          actor.tenantId,
          actor.userId,
          endpoint,
          meta.idempotencyKey,
          payloadHash,
          JSON.stringify(response),
        ],
      );
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'commission.mvp.rate_set',
        targetType: 'resource',
        targetId: input.resourceId,
        outcome: 'success',
        requestId: meta.requestId,
        metadata: { rateBps: input.rateBps, version: last + 1, currency: b.currency },
      });
      return response;
    },
  );
}

export async function readMvpCommissions(pool: Pool, actor: Actor, month: string | undefined) {
  authorize(actor);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const b = await branch(client, actor);
      const period = month ?? b.month;
      const own = actor.role === 'barber';
      const totals = await client.query(
        `SELECT c.beneficiary_resource_id AS "resourceId",r.name AS "barber",c.currency,
      sum(c.base_minor)::text AS "serviceMinor",sum(c.commission_minor)::text AS "commissionMinor",
      sum(coalesce((c.explanation_json->>'tipMinor')::bigint,0))::text AS "tipMinor",count(*)::int AS "salesCount"
      FROM commission.calculations c JOIN core.resources r ON r.tenant_id=c.tenant_id AND r.id=c.beneficiary_resource_id
      WHERE c.tenant_id=$1 AND r.branch_id=$2 AND c.mvp_calculation AND c.status='pending'
      AND c.created_at>=($3::date::timestamp AT TIME ZONE $4) AND c.created_at<(($3::date+interval '1 month') AT TIME ZONE $4)
      AND (NOT $5::boolean OR EXISTS(SELECT 1 FROM iam.staff_credentials sc WHERE sc.tenant_id=c.tenant_id AND sc.user_id=$6 AND sc.active AND sc.role_code='barber' AND sc.resource_id=c.beneficiary_resource_id))
      GROUP BY c.beneficiary_resource_id,r.name,c.currency ORDER BY r.name,c.currency`,
        [actor.tenantId, b.id, period + '-01', b.time_zone, own, actor.userId],
      );
      const rates = own
        ? []
        : (
            await client.query(
              `SELECT r.id AS "resourceId",r.name AS "barber",v.rate_bps AS "rateBps",v.currency,coalesce(v.version_number,0) AS version
      FROM iam.staff_credentials sc JOIN core.resources r ON r.tenant_id=sc.tenant_id AND r.id=sc.resource_id
      LEFT JOIN LATERAL (SELECT pv.rate_bps,pv.currency,pv.version_number FROM commission.plans p JOIN commission.plan_versions pv ON pv.tenant_id=p.tenant_id AND pv.plan_id=p.id
        WHERE p.tenant_id=r.tenant_id AND p.code='mvp-'||r.id::text AND p.resource_id=r.id AND p.status='active' AND pv.status='published' ORDER BY pv.version_number DESC LIMIT 1) v ON true
      WHERE sc.tenant_id=$1 AND sc.branch_id=$2 AND sc.role_code='barber' AND sc.active AND r.active AND r.deleted_at IS NULL ORDER BY r.name`,
              [actor.tenantId, b.id],
            )
          ).rows;
      return {
        month: period,
        timeZone: b.time_zone,
        currency: b.currency,
        role: actor.role,
        totals: totals.rows,
        rates,
      };
    },
  );
}
