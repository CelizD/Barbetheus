import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import {
  assertAuthorized,
  assertInteractiveSession,
  type VerifiedActorContext,
} from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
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
  /** Only `canceled` is a tenant-initiated status change; payment states come from the provider. */
  status: z.enum(['trialing', 'active', 'past_due', 'suspended', 'canceled']).optional(),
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
  /** Status after time-based rules (expired trial / past-due grace), used for gating. */
  readonly effectiveStatus: SaasSubscriptionStatus;
  readonly cancelAtPeriodEnd: boolean;
  readonly billingProvider: string | null;
  readonly hasProviderSubscription: boolean;
  readonly pendingCheckout?: { readonly planCode: SaasPlanCode; readonly expiresAt: string };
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

interface SubscriptionRow {
  tenant_id: string;
  plan_code: SaasPlanCode;
  status: SaasSubscriptionStatus;
  effective_status: SaasSubscriptionStatus;
  max_branches: number;
  max_staff: number;
  monthly_price_minor: string;
  currency: CurrencyCode;
  current_period_start: Date;
  current_period_end: Date;
  retention_until: Date | null;
  suspended_reason: string | null;
  cancel_at_period_end: boolean;
  billing_provider: string | null;
  provider_subscription_id: string | null;
  manual_valid_until: Date | null;
}

const SUBSCRIPTION_COLUMNS = `tenant_id, plan_code, status,
  CASE WHEN manual_valid_until IS NOT NULL AND manual_valid_until <= now() THEN 'suspended'
    ELSE core.effective_subscription_status(status, current_period_end, past_due_since) END AS effective_status,
  max_branches, max_staff, monthly_price_minor, currency, current_period_start, current_period_end,
  retention_until, suspended_reason, cancel_at_period_end, billing_provider, provider_subscription_id,
  manual_valid_until`;

function toView(row: SubscriptionRow, usage: TenantUsageSnapshot): SubscriptionView {
  return {
    tenantId: row.tenant_id,
    planCode: row.plan_code,
    status: row.status,
    effectiveStatus: row.effective_status,
    cancelAtPeriodEnd: row.cancel_at_period_end,
    billingProvider: row.billing_provider,
    hasProviderSubscription: row.provider_subscription_id !== null,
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
}

/** Length of the free trial granted at onboarding (product decision, see ADR-011). */
export const TRIAL_DAYS = 14;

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
      const subRes = await client.query<SubscriptionRow>(
        `SELECT ${SUBSCRIPTION_COLUMNS} FROM core.saas_subscriptions WHERE tenant_id = $1`,
        [actor.tenantId],
      );
      const usage = await queryUsage(client, actor.tenantId);
      const row = subRes.rows[0];
      if (!row) throw new AppError('NOT_FOUND');
      const view = toView(row, usage);
      if (view.hasProviderSubscription || row.manual_valid_until) return view;
      const schema = (
        await client.query<{ present: boolean }>(
          "SELECT to_regclass('core.billing_checkout_intents') IS NOT NULL AS present",
        )
      ).rows[0]?.present;
      if (!schema) return view;
      const pending = (
        await client.query<{ plan_code: SaasPlanCode; expires_at: Date }>(
          "SELECT plan_code,expires_at FROM core.billing_checkout_intents WHERE tenant_id=$1 AND state='pending'",
          [actor.tenantId],
        )
      ).rows[0];
      return pending
        ? {
            ...view,
            pendingCheckout: {
              planCode: pending.plan_code,
              expiresAt: pending.expires_at.toISOString(),
            },
          }
        : view;
    },
  );
}

const PLAN_RANK: Readonly<Record<SaasPlanCode, number>> = { starter: 1, growth: 2, enterprise: 3 };

/**
 * Tenant-initiated subscription changes. A tenant can NEVER grant itself paid state: upgrades and
 * reactivation happen only through the payment provider (checkout + verified webhooks). Allowed:
 * pick a plan while trialing, downgrade, and cancel (when not billed through a provider; provider
 * subscriptions are canceled in the billing portal). Data is never deleted (FR-017, BR-069, BR-070).
 */
export async function upsertTenantSubscription(
  pool: Pool,
  actor: VerifiedActorContext,
  input: UpsertSubscriptionInput,
  meta: SubscriptionAuditMeta,
): Promise<SubscriptionView> {
  // Requires tenant.manage + MFA + recent reauth (SEC-004, SEC-005)
  assertAuthorized(actor, { action: 'tenant.manage', tenantId: actor.tenantId });
  assertInteractiveSession(actor);
  const plan = SAAS_PLAN_CATALOG[input.planCode];

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const prevRes = await client.query<SubscriptionRow>(
        `SELECT ${SUBSCRIPTION_COLUMNS} FROM core.saas_subscriptions WHERE tenant_id = $1 FOR UPDATE`,
        [actor.tenantId],
      );
      const prev = prevRes.rows[0] ?? null;
      const forbid = (issue: string): never => {
        throw new AppError('FORBIDDEN', { details: [{ field: 'subscription', issue }] });
      };

      if (prev?.manual_valid_until) {
        return forbid('Manual subscriptions are managed only by Volantius.');
      }

      const now = new Date();
      let targetStatus: SaasSubscriptionStatus;
      if (!prev) {
        if (input.status && input.status !== 'trialing') {
          forbid('A new subscription always starts as a trial; payment activates it.');
        }
        targetStatus = 'trialing';
      } else if (input.status === 'canceled') {
        if (prev.provider_subscription_id) {
          throw new AppError('CONFLICT', {
            details: [
              { field: 'status', issue: 'Cancel provider subscriptions in the billing portal.' },
            ],
          });
        }
        targetStatus = 'canceled';
      } else if (input.status && input.status !== prev.status) {
        return forbid('Payment states are managed by the billing provider.');
      } else {
        targetStatus = prev.status;
      }

      if (prev && plan.code !== prev.plan_code) {
        const isDowngrade = PLAN_RANK[plan.code] < PLAN_RANK[prev.plan_code];
        if (prev.provider_subscription_id) {
          forbid(
            'Change the plan of a billed subscription through checkout or the billing portal.',
          );
        }
        if (!isDowngrade && prev.status !== 'trialing') {
          forbid('Upgrades require payment through checkout.');
        }
        if (prev.status === 'suspended' || prev.status === 'canceled') {
          forbid('Reactivate the subscription through checkout first.');
        }
      }

      const periodStart = prev ? prev.current_period_start : now;
      const periodEnd = prev
        ? prev.current_period_end
        : new Date(now.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
      const retentionUntil =
        targetStatus === 'canceled'
          ? (prev?.retention_until ?? new Date(now.getTime() + input.retentionDays * 86_400_000))
          : (prev?.retention_until ?? null);
      const suspendedReason =
        targetStatus === 'canceled'
          ? (input.reason ?? 'tenant_canceled')
          : (prev?.suspended_reason ?? null);

      const upsertRes = await client.query<SubscriptionRow>(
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
             retention_until = EXCLUDED.retention_until,
             suspended_reason = EXCLUDED.suspended_reason
         RETURNING ${SUBSCRIPTION_COLUMNS}`,
        [
          actor.tenantId,
          plan.code,
          targetStatus,
          plan.maxBranches,
          plan.maxStaff,
          plan.monthlyPriceMinor,
          plan.currency,
          periodStart.toISOString(),
          periodEnd.toISOString(),
          retentionUntil ? retentionUntil.toISOString() : null,
          suspendedReason,
        ],
      );

      const eventType = classifySubscriptionTransition({
        fromPlan: prev?.plan_code ?? null,
        toPlan: plan.code,
        fromStatus: prev?.status ?? null,
        toStatus: targetStatus,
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
          targetStatus,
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
          toStatus: targetStatus,
        },
      });

      return toView(upsertRes.rows[0]!, await queryUsage(client, actor.tenantId));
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
      status: view.effectiveStatus,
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
      status: view.effectiveStatus,
      maxBranches: view.maxBranches,
      maxStaff: view.maxStaff,
    },
    operation,
    view.usage,
  );
}
