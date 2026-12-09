import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import type { RequestId } from '@/shared/kernel/ids';
import type { CurrencyCode } from '@/shared/kernel/money';
import {
  SAAS_PLAN_CATALOG,
  assertSubscriptionAllows,
  classifySubscriptionTransition,
  evaluateSubscriptionGate,
  type SaasPlanCode,
  type SaasSubscriptionStatus,
  type SubscriptionGateResult,
  type TenantUsageSnapshot,
} from '../domain/subscription';

export const upsertSubscriptionSchema = z.object({
  planCode: z.enum(['starter', 'growth', 'enterprise']),
  status: z.enum(['trialing', 'active', 'past_due', 'suspended', 'canceled']).default('active'),
  reason: z.string().trim().max(240).optional(),
  retentionDays: z.number().int().min(30).max(3650).default(90),
});

export const checkSubscriptionOperationSchema = z.object({
  operation: z.string().trim().min(2).max(60),
});

export type UpsertSubscriptionInput = z.infer<typeof upsertSubscriptionSchema>;

export interface SubscriptionView {
  readonly tenantId: string;
  readonly planCode: SaasPlanCode;
  readonly status: SaasSubscriptionStatus;
  readonly maxBranches: number;
  readonly maxStaff: number;
  readonly monthlyPriceMinor: number;
  readonly currency: CurrencyCode;
  readonly currentPeriodStart: string;
  readonly currentPeriodEnd: string;
  readonly retentionUntil: string | null;
  readonly suspendedReason: string | null;
  readonly usage: TenantUsageSnapshot;
  readonly overLimit: {
    readonly branches: boolean;
    readonly staff: boolean;
  };
}

export interface SubscriptionAuditMeta {
  readonly requestId: RequestId;
  readonly clientIp?: string | null;
}

async function queryUsage(client: PoolClient, tenantId: string): Promise<TenantUsageSnapshot> {
  const branchRes = await client.query<{ cnt: string }>(
    `SELECT COUNT(*)::bigint AS cnt
     FROM core.branches
     WHERE tenant_id = $1 AND status = 'active' AND deleted_at IS NULL`,
    [tenantId],
  );
  const staffRes = await client.query<{ cnt: string }>(
    `SELECT COUNT(*)::bigint AS cnt
     FROM iam.memberships
     WHERE tenant_id = $1 AND status = 'active'`,
    [tenantId],
  );
  return {
    activeBranches: Number(branchRes.rows[0]?.cnt ?? 0),
    activeStaff: Number(staffRes.rows[0]?.cnt ?? 0),
  };
}

/**
 * Returns the tenant's current SaaS subscription, plan limits, retention state, and live usage.
 */
export async function getTenantSubscription(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<SubscriptionView> {
  assertAuthorized(actor, { action: 'report.read', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const subRes = await client.query<{
        tenant_id: string;
        plan_code: SaasPlanCode;
        status: SaasSubscriptionStatus;
        max_branches: number;
        max_staff: number;
        monthly_price_minor: string;
        currency: CurrencyCode;
        current_period_start: Date;
        current_period_end: Date;
        retention_until: Date | null;
        suspended_reason: string | null;
      }>(
        `SELECT tenant_id, plan_code, status, max_branches, max_staff, monthly_price_minor,
                currency, current_period_start, current_period_end, retention_until, suspended_reason
         FROM core.saas_subscriptions
         WHERE tenant_id = $1`,
        [actor.tenantId],
      );

      const usage = await queryUsage(client, actor.tenantId);
      const row = subRes.rows[0];
      if (!row) {
        const def = SAAS_PLAN_CATALOG.starter;
        const now = new Date();
        const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
        return {
          tenantId: actor.tenantId,
          planCode: def.code,
          status: 'trialing',
          maxBranches: def.maxBranches,
          maxStaff: def.maxStaff,
          monthlyPriceMinor: def.monthlyPriceMinor,
          currency: def.currency,
          currentPeriodStart: now.toISOString(),
          currentPeriodEnd: periodEnd.toISOString(),
          retentionUntil: null,
          suspendedReason: null,
          usage,
          overLimit: {
            branches: usage.activeBranches > def.maxBranches,
            staff: usage.activeStaff > def.maxStaff,
          },
        };
      }

      return {
        tenantId: row.tenant_id,
        planCode: row.plan_code,
        status: row.status,
        maxBranches: row.max_branches,
        maxStaff: row.max_staff,
        monthlyPriceMinor: Number(row.monthly_price_minor),
        currency: row.currency,
        currentPeriodStart: row.current_period_start.toISOString(),
        currentPeriodEnd: row.current_period_end.toISOString(),
        retentionUntil: row.retention_until ? row.retention_until.toISOString() : null,
        suspendedReason: row.suspended_reason,
        usage,
        overLimit: {
          branches: usage.activeBranches > row.max_branches,
          staff: usage.activeStaff > row.max_staff,
        },
      };
    },
  );
}

/**
 * Updates SaaS plan or lifecycle status (upgrade, downgrade, suspend, cancel, reactivate).
 * NEVER deletes tenant data on downgrade or suspension (FR-017, BR-069, BR-070).
 */
export async function upsertTenantSubscription(
  pool: Pool,
  actor: VerifiedActorContext,
  input: UpsertSubscriptionInput,
  meta: SubscriptionAuditMeta,
): Promise<SubscriptionView> {
  // Requires tenant.manage + MFA + recent reauth (SEC-004, SEC-005)
  assertAuthorized(actor, { action: 'tenant.manage', tenantId: actor.tenantId });
  const plan = SAAS_PLAN_CATALOG[input.planCode];

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const prevRes = await client.query<{
        plan_code: SaasPlanCode;
        status: SaasSubscriptionStatus;
      }>(
        `SELECT plan_code, status
         FROM core.saas_subscriptions
         WHERE tenant_id = $1
         FOR UPDATE`,
        [actor.tenantId],
      );
      const prev = prevRes.rows[0] ?? null;

      const now = new Date();
      const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
      const retentionUntil =
        input.status === 'suspended' || input.status === 'canceled'
          ? new Date(now.getTime() + input.retentionDays * 24 * 60 * 60 * 1000)
          : null;
      const suspendedReason =
        input.status === 'suspended' || input.status === 'canceled'
          ? (input.reason ?? 'billing_suspension')
          : null;

      const upsertRes = await client.query<{
        tenant_id: string;
        plan_code: SaasPlanCode;
        status: SaasSubscriptionStatus;
        max_branches: number;
        max_staff: number;
        monthly_price_minor: string;
        currency: CurrencyCode;
        current_period_start: Date;
        current_period_end: Date;
        retention_until: Date | null;
        suspended_reason: string | null;
      }>(
        `INSERT INTO core.saas_subscriptions (
           tenant_id, plan_code, status, max_branches, max_staff, monthly_price_minor,
           currency, current_period_start, current_period_end, retention_until, suspended_reason
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (tenant_id) DO UPDATE
         SET plan_code = EXCLUDED.plan_code,
             status = EXCLUDED.status,
             max_branches = EXCLUDED.max_branches,
             max_staff = EXCLUDED.max_staff,
             monthly_price_minor = EXCLUDED.monthly_price_minor,
             currency = EXCLUDED.currency,
             current_period_start = EXCLUDED.current_period_start,
             current_period_end = EXCLUDED.current_period_end,
             retention_until = EXCLUDED.retention_until,
             suspended_reason = EXCLUDED.suspended_reason
         RETURNING tenant_id, plan_code, status, max_branches, max_staff, monthly_price_minor,
                   currency, current_period_start, current_period_end, retention_until, suspended_reason`,
        [
          actor.tenantId,
          plan.code,
          input.status,
          plan.maxBranches,
          plan.maxStaff,
          plan.monthlyPriceMinor,
          plan.currency,
          now.toISOString(),
          periodEnd.toISOString(),
          retentionUntil ? retentionUntil.toISOString() : null,
          suspendedReason,
        ],
      );

      const eventType = classifySubscriptionTransition({
        fromPlan: prev?.plan_code ?? null,
        toPlan: plan.code,
        fromStatus: prev?.status ?? null,
        toStatus: input.status,
      });

      await client.query(
        `INSERT INTO core.saas_subscription_events (
           tenant_id, event_type, from_plan_code, to_plan_code, from_status, to_status, reason, actor_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          actor.tenantId,
          eventType,
          prev?.plan_code ?? null,
          plan.code,
          prev?.status ?? null,
          input.status,
          input.reason ?? null,
          actor.userId,
        ],
      );

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: `core.subscription.${eventType}`,
        targetType: 'subscription',
        targetId: actor.tenantId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          fromPlan: prev?.plan_code ?? null,
          toPlan: plan.code,
          fromStatus: prev?.status ?? null,
          toStatus: input.status,
          retentionUntil: retentionUntil ? retentionUntil.toISOString() : null,
        },
      });

      const usage = await queryUsage(client, actor.tenantId);
      const row = upsertRes.rows[0]!;
      return {
        tenantId: row.tenant_id,
        planCode: row.plan_code,
        status: row.status,
        maxBranches: row.max_branches,
        maxStaff: row.max_staff,
        monthlyPriceMinor: Number(row.monthly_price_minor),
        currency: row.currency,
        currentPeriodStart: row.current_period_start.toISOString(),
        currentPeriodEnd: row.current_period_end.toISOString(),
        retentionUntil: row.retention_until ? row.retention_until.toISOString() : null,
        suspendedReason: row.suspended_reason,
        usage,
        overLimit: {
          branches: usage.activeBranches > row.max_branches,
          staff: usage.activeStaff > row.max_staff,
        },
      };
    },
  );
}

/**
 * Evaluates server-side plan limit and suspension policy for a target operation (BR-003, BR-069, BR-070).
 */
export async function checkSubscriptionOperation(
  pool: Pool,
  actor: VerifiedActorContext,
  operation: string,
): Promise<{ readonly decision: SubscriptionGateResult; readonly usage: TenantUsageSnapshot }> {
  const view = await getTenantSubscription(pool, actor);
  const decision = evaluateSubscriptionGate(
    {
      planCode: view.planCode,
      status: view.status,
      maxBranches: view.maxBranches,
      maxStaff: view.maxStaff,
    },
    operation,
    view.usage,
  );
  return { decision, usage: view.usage };
}

/**
 * Throws RULE_VIOLATION if the tenant's current subscription blocks the operation.
 */
export async function assertPlanAllowsOperation(
  pool: Pool,
  actor: VerifiedActorContext,
  operation: string,
): Promise<void> {
  const view = await getTenantSubscription(pool, actor);
  assertSubscriptionAllows(
    {
      planCode: view.planCode,
      status: view.status,
      maxBranches: view.maxBranches,
      maxStaff: view.maxStaff,
    },
    operation,
    view.usage,
  );
}
