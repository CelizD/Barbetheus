import { AppError } from '@/shared/http/errors';
import type { BranchId, TenantId, UserId } from '@/shared/kernel/ids';
import { SystemClock, type Clock } from '@/shared/kernel/time';

/**
 * Canonical roles (MASTER_SPECIFICATION.md §3).
 */
export const SYSTEM_ROLES = [
  'owner',
  'admin',
  'manager',
  'receptionist',
  'barber',
  'customer',
  'volantius_support',
] as const;

export type SystemRole = (typeof SYSTEM_ROLES)[number];

/**
 * Canonical role permission templates (MASTER_SPECIFICATION.md §3, API_SPECIFICATION.md §4).
 * Roles are templates; authorization ALWAYS checks explicit permissions on the verified actor.
 */
export const ROLE_PERMISSION_TEMPLATES: Readonly<Record<SystemRole, readonly string[]>> =
  Object.freeze({
    owner: [
      'tenant.manage',
      'branch.manage',
      'iam.manage',
      'catalog.manage',
      'customer.read',
      'customer.write',
      'customer.export',
      'booking.read',
      'booking.write',
      'sales.read',
      'sales.write',
      'sales.refund',
      'sales.discount',
      'cash.operate',
      'cash.close',
      'commission.read',
      'commission.manage',
      'inventory.read',
      'inventory.write',
      'loyalty.manage',
      'messaging.manage',
      'report.read',
      'report.export',
      'audit.read',
      'offline.sync',
    ],
    admin: [
      'branch.manage',
      'iam.manage',
      'catalog.manage',
      'customer.read',
      'customer.write',
      'booking.read',
      'booking.write',
      'sales.read',
      'sales.write',
      'sales.refund',
      'sales.discount',
      'cash.operate',
      'cash.close',
      'commission.read',
      'commission.manage',
      'inventory.read',
      'inventory.write',
      'loyalty.manage',
      'messaging.manage',
      'report.read',
      'audit.read',
      'offline.sync',
    ],
    manager: [
      'customer.read',
      'customer.write',
      'booking.read',
      'booking.write',
      'sales.read',
      'sales.write',
      'sales.refund',
      'sales.discount',
      'cash.operate',
      'cash.close',
      'commission.read',
      'inventory.read',
      'inventory.write',
      'report.read',
      'offline.sync',
    ],
    receptionist: [
      'customer.read',
      'customer.write',
      'booking.read',
      'booking.write',
      'sales.read',
      'sales.write',
      'cash.operate',
      'offline.sync',
    ],
    barber: ['booking.read', 'booking.write', 'commission.read'],
    customer: ['booking.read', 'booking.write'],
    volantius_support: ['audit.read', 'report.read'],
  });

export const MFA_MANDATORY_ROLES: ReadonlySet<SystemRole> = new Set(['owner', 'volantius_support']);

const HIGH_IMPACT_MFA_ACTIONS: ReadonlySet<string> = new Set([
  'tenant.manage',
  'iam.manage',
  'sales.refund',
  'customer.export',
  'commission.manage',
  'report.export',
]);

const RECENT_REAUTH_ACTIONS: ReadonlySet<string> = new Set([
  'tenant.manage',
  'iam.manage',
  'customer.export',
]);

const BRANCH_SCOPED_ROLES: ReadonlySet<SystemRole> = new Set(['manager', 'receptionist', 'barber']);

export function isBranchScopedRole(role: string): boolean {
  return (BRANCH_SCOPED_ROLES as ReadonlySet<string>).has(role);
}

/**
 * Asserts the actor may operate on a specific branch (SEC-002). Branch-scoped roles are
 * pinned to the branch of their verified session; tenant-wide roles may use any branch
 * of their tenant. Throws FORBIDDEN otherwise.
 */
export function assertBranchAccess(actor: VerifiedActorContext, branchId: string): void {
  if (isBranchScopedRole(actor.role) && actor.branchId !== branchId) {
    throw new AppError('FORBIDDEN', {
      details: [{ field: 'branchId', issue: 'Branch is outside the actor scope.' }],
    });
  }
}

export const DEFAULT_REAUTH_WINDOW_MS = 15 * 60 * 1000;

/**
 * Verified server-side execution context (SEC-001, SEC-002, SEC-004, SEC-005).
 */
export interface VerifiedActorContext {
  readonly sessionId: string;
  readonly userId: UserId;
  readonly tenantId: TenantId;
  readonly branchId?: BranchId;
  readonly role: SystemRole;
  readonly permissions: ReadonlySet<string>;
  readonly mfaVerifiedAt?: Date | null;
  readonly reauthenticatedAt?: Date | null;
}

export interface AuthorizationRequest {
  readonly action: string;
  readonly tenantId: TenantId;
  readonly branchId?: BranchId;
  readonly reauthWindowMs?: number;
}

export type AuthorizationDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: 'FORBIDDEN' | 'MFA_REQUIRED' | 'REAUTH_REQUIRED' };

export function requiresMfa(role: SystemRole, action: string): boolean {
  return MFA_MANDATORY_ROLES.has(role) || HIGH_IMPACT_MFA_ACTIONS.has(action);
}

export function requiresRecentReauth(action: string): boolean {
  return RECENT_REAUTH_ACTIONS.has(action);
}

/**
 * Server-side RBAC + MFA + Reauth + Tenant/Branch authorization engine (SEC-002, SEC-004, SEC-005).
 * Denies by default.
 */
export function evaluateAuthorization(
  actor: VerifiedActorContext,
  request: AuthorizationRequest,
  clock: Clock = new SystemClock(),
): AuthorizationDecision {
  // 1. Strict tenant match
  if (actor.tenantId !== request.tenantId) {
    return { allowed: false, reason: 'FORBIDDEN' };
  }

  // 2. Explicit permission check (never inferred from UI or role name alone)
  if (!actor.permissions.has(request.action)) {
    return { allowed: false, reason: 'FORBIDDEN' };
  }

  // 3. Branch scope enforcement for branch-scoped roles
  if (
    BRANCH_SCOPED_ROLES.has(actor.role) &&
    request.branchId !== undefined &&
    actor.branchId !== request.branchId
  ) {
    return { allowed: false, reason: 'FORBIDDEN' };
  }

  // 4. Mandatory MFA for owner, support, and high-impact actions (SEC-005)
  if (requiresMfa(actor.role, request.action) && !actor.mfaVerifiedAt) {
    return { allowed: false, reason: 'MFA_REQUIRED' };
  }

  // 5. Recent reauthentication for critical security/role/export actions (SEC-004)
  if (requiresRecentReauth(request.action)) {
    const windowMs = request.reauthWindowMs ?? DEFAULT_REAUTH_WINDOW_MS;
    if (!actor.reauthenticatedAt) {
      return { allowed: false, reason: 'REAUTH_REQUIRED' };
    }
    const elapsedMs = clock.now().getTime() - actor.reauthenticatedAt.getTime();
    if (elapsedMs < 0 || elapsedMs > windowMs) {
      return { allowed: false, reason: 'REAUTH_REQUIRED' };
    }
  }

  return { allowed: true };
}

export function assertAuthorized(
  actor: VerifiedActorContext,
  request: AuthorizationRequest,
  clock: Clock = new SystemClock(),
): void {
  const decision = evaluateAuthorization(actor, request, clock);
  if (!decision.allowed) {
    throw new AppError(decision.reason);
  }
}
