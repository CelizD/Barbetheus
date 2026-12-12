import type { Pool } from 'pg';
import { AppError } from '@/shared/http/errors';
import type { VerifiedActorContext } from '../domain/rbac';

export interface PlatformTenantSummary {
  readonly tenantId: string;
  readonly slug: string;
  readonly name: string;
  readonly status: string;
  readonly activeBranches: number;
  readonly planCode: string | null;
  readonly subscriptionStatus: string | null;
  readonly manualValidUntil: string | null;
  readonly activeSupportGrants: number;
  readonly createdAt: string;
}

export interface PlatformSupportGrantSummary {
  readonly id: string;
  readonly tenantId: string;
  readonly supportUserId: string;
  readonly reason: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

function assertPlatformSuperAdmin(actor: VerifiedActorContext): void {
  if (actor.role !== 'volantius_support') {
    throw new AppError('FORBIDDEN', {
      details: [{ issue: 'Platform super-admin access requires volantius_support role.' }],
    });
  }
  if (!actor.mfaVerifiedAt) {
    throw new AppError('MFA_REQUIRED');
  }
}

/**
 * Lists all registered barbershop tenants with operational health counters (zero customer PII).
 * Strictly gated to MFA-verified volantius_support actors.
 */
export async function listPlatformTenants(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<readonly PlatformTenantSummary[]> {
  assertPlatformSuperAdmin(actor);
  const res = await pool.query<{
    id: string;
    slug: string;
    name: string;
    status: string;
    active_branches: string;
    plan_code: string | null;
    subscription_status: string | null;
    manual_valid_until: Date | null;
    active_grants: string;
    created_at: Date;
  }>(
    `SELECT t.id, t.slug, t.name, t.status, t.created_at,
            (SELECT count(*)::text FROM core.branches b WHERE b.tenant_id = t.id AND b.status = 'active') AS active_branches,
            (SELECT s.plan_code FROM core.saas_subscriptions s WHERE s.tenant_id = t.id ORDER BY s.updated_at DESC LIMIT 1) AS plan_code,
            core.tenant_effective_subscription_status(t.id) AS subscription_status,
            (SELECT s.manual_valid_until FROM core.saas_subscriptions s WHERE s.tenant_id = t.id) AS manual_valid_until,
            (SELECT count(*)::text FROM audit.access_grants g WHERE g.tenant_id = t.id AND g.revoked_at IS NULL AND g.expires_at > now()) AS active_grants
     FROM iam.tenants t
     WHERE t.deleted_at IS NULL
     ORDER BY t.created_at DESC
     LIMIT 100`,
  );

  return res.rows.map((r) => ({
    tenantId: r.id,
    slug: r.slug,
    name: r.name,
    status: r.status,
    activeBranches: Number(r.active_branches),
    planCode: r.plan_code,
    subscriptionStatus: r.subscription_status,
    manualValidUntil: r.manual_valid_until?.toISOString() ?? null,
    activeSupportGrants: Number(r.active_grants),
    createdAt: r.created_at.toISOString(),
  }));
}

/**
 * Lists recent audited support grants across the platform for Volantius governance.
 */
export async function listPlatformSupportGrants(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<readonly PlatformSupportGrantSummary[]> {
  assertPlatformSuperAdmin(actor);
  const res = await pool.query<{
    id: string;
    tenant_id: string;
    support_user_id: string;
    reason: string;
    expires_at: Date;
    revoked_at: Date | null;
    created_at: Date;
  }>(
    `SELECT id, tenant_id, support_user_id, purpose AS reason, expires_at, revoked_at, created_at
     FROM audit.access_grants
     ORDER BY created_at DESC
     LIMIT 100`,
  );

  return res.rows.map((r) => ({
    id: r.id,
    tenantId: r.tenant_id,
    supportUserId: r.support_user_id,
    reason: r.reason,
    expiresAt: r.expires_at.toISOString(),
    revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
  }));
}
