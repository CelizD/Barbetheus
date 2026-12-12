import type { Pool } from 'pg';
import { withUnscopedAppTransaction } from '@/adapters/postgres/tenant-context';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import {
  parseBranchId,
  parseTenantId,
  parseUserId,
  uuidSchema,
  type BranchId,
  type TenantId,
} from '@/shared/kernel/ids';
import { SystemClock, type Clock } from '@/shared/kernel/time';
import {
  SYSTEM_ROLES,
  isBranchScopedRole,
  type SystemRole,
  type VerifiedActorContext,
} from '../domain/rbac';
import { extractSessionToken, hashSessionToken, isValidCsrfOrigin } from '../domain/session';

function isSystemRole(value: string): value is SystemRole {
  return (SYSTEM_ROLES as readonly string[]).includes(value);
}

/**
 * Resolves and verifies the server-side actor context from an HTTP request (SEC-001, SEC-002).
 * NEVER trusts X-Tenant-Id from the client without proving an active session + active membership
 * in PostgreSQL via `iam.resolve_verified_session`.
 */
export async function resolveRequestActor(
  pool: Pool,
  request: Request,
  clock: Clock = new SystemClock(),
): Promise<VerifiedActorContext> {
  const env = getServerEnv();
  if (!isValidCsrfOrigin(request, env.NEXT_PUBLIC_APP_URL)) {
    throw new AppError('FORBIDDEN', {
      details: [{ field: 'origin', issue: 'Invalid or missing CSRF origin.' }],
    });
  }

  const rawToken = extractSessionToken(request);
  if (!rawToken) {
    throw new AppError('UNAUTHORIZED');
  }

  const rawTenantId = request.headers.get('x-tenant-id');
  if (!rawTenantId || !uuidSchema.safeParse(rawTenantId).success) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'X-Tenant-Id', issue: 'Valid UUID header X-Tenant-Id is required.' }],
    });
  }

  const tenantId: TenantId = parseTenantId(rawTenantId);
  const rawBranchHeader = request.headers.get('x-branch-id');
  let requestedBranchId: BranchId | undefined;
  if (rawBranchHeader) {
    if (!uuidSchema.safeParse(rawBranchHeader).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'X-Branch-Id', issue: 'Header X-Branch-Id must be a valid UUID.' }],
      });
    }
    requestedBranchId = parseBranchId(rawBranchHeader);
  }

  const tokenHash = hashSessionToken(rawToken);
  const nowIso = clock.now().toISOString();

  const row = await withUnscopedAppTransaction(pool, async (client) => {
    const result = await client.query<{
      session_id: string;
      user_id: string;
      tenant_id: string;
      branch_id: string | null;
      role_code: string;
      mfa_verified_at: Date | null;
      reauthenticated_at: Date | null;
      permissions: string[];
    }>('SELECT * FROM iam.resolve_verified_session($1, $2, $3)', [tokenHash, tenantId, nowIso]);
    return result.rows[0] ?? null;
  });

  // Never reveal whether the tenant exists or the token belongs to another tenant (SEC-003)
  if (!row || !isSystemRole(row.role_code)) {
    throw new AppError('UNAUTHORIZED');
  }

  // Branch-scoped roles are pinned to the branch stored in their verified session; the
  // client header can only narrow, never widen, scope (SEC-002). Fail closed if unpinned.
  let resolvedBranchId: BranchId | undefined;
  if (isBranchScopedRole(row.role_code)) {
    if (!row.branch_id || (requestedBranchId && requestedBranchId !== row.branch_id)) {
      throw new AppError('FORBIDDEN', {
        details: [{ field: 'X-Branch-Id', issue: 'Branch is outside the actor scope.' }],
      });
    }
    resolvedBranchId = parseBranchId(row.branch_id);
  } else {
    resolvedBranchId = row.branch_id ? parseBranchId(row.branch_id) : requestedBranchId;
  }

  return {
    sessionId: row.session_id,
    userId: parseUserId(row.user_id),
    tenantId: parseTenantId(row.tenant_id),
    ...(resolvedBranchId ? { branchId: resolvedBranchId } : {}),
    role: row.role_code,
    permissions: new Set(row.permissions),
    mfaVerifiedAt: row.mfa_verified_at,
    reauthenticatedAt: row.reauthenticated_at,
  };
}
