import type { BranchId, TenantId, UserId } from '@/shared/kernel/ids';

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
 * Verified server-side execution context (SEC-001, SEC-002).
 * Must NEVER be constructed directly from unverified client headers.
 */
export interface VerifiedActorContext {
  readonly userId: UserId;
  readonly tenantId: TenantId;
  readonly branchId?: BranchId;
  readonly role: SystemRole;
  readonly permissions: ReadonlySet<string>;
}
