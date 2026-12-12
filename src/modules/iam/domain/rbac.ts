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

const MFA_MANDATORY_ROLES: ReadonlySet<SystemRole> = new Set(['owner', 'volantius_support']);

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
  /** Set when the request authenticated with a tenant API key instead of an interactive session. */
  readonly apiKeyId?: string;
  /** Code of the tenant custom role (iam.roles.code) when the member holds one; `role` is then its policy base. */
  readonly customRoleCode?: string;
}

/**
 * Permissions an API key may ever carry. Deliberately excludes IAM/tenant administration, refunds,
 * cash closing, exports and commission management: those need an interactive, MFA-verified human.
 */
export const API_KEY_SCOPES = [
  'booking.read',
  'booking.write',
  'customer.read',
  'customer.write',
  'sales.read',
  'inventory.read',
  'inventory.write',
  'commission.read',
  'report.read',
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

/** Session-bound operations (MFA, reauth, session management) are never available to API keys. */
export function assertInteractiveSession(actor: VerifiedActorContext): void {
  if (actor.apiKeyId) {
    throw new AppError('FORBIDDEN', {
      details: [{ issue: 'This operation requires an interactive user session.' }],
    });
  }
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

/**
 * Step-up gate for platform-level actions: the session must carry a verified second factor AND a
 * password reauthentication inside the window (SEC-004, SEC-005, SEC-009).
 */
export function assertStepUp(
  actor: VerifiedActorContext,
  clock: Clock = new SystemClock(),
  windowMs: number = DEFAULT_REAUTH_WINDOW_MS,
): void {
  if (!actor.mfaVerifiedAt) {
    throw new AppError('MFA_REQUIRED');
  }
  const at = actor.reauthenticatedAt;
  if (!at || clock.now().getTime() - at.getTime() > windowMs) {
    throw new AppError('REAUTH_REQUIRED');
  }
}
