import type { Pool } from 'pg';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { assertMvpRequestRole } from '../domain/mvp-access';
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
  API_KEY_SCOPES,
  SYSTEM_ROLES,
  type SystemRole,
  type VerifiedActorContext,
} from '../domain/rbac';
import { extractSessionToken, hashSessionToken, isValidCsrfOrigin } from '../domain/session';
import { hashSecretToken } from '../domain/security-tokens';

function isSystemRole(value: string): value is SystemRole {
  return (SYSTEM_ROLES as readonly string[]).includes(value);
}

const API_KEY_PREFIX = 'bt_live_';
export const CUSTOM_ROLE_PREFIX = 'custom_';
const API_KEY_ALLOWED: ReadonlySet<string> = new Set(API_KEY_SCOPES);

/**
 * Authenticates a scoped tenant API key (SEC-001). The key only works for the tenant it was issued
 * in, can never carry MFA/reauth, and its effective permissions are the intersection of the stored
 * scopes with the API-key allow-list (so a tampered row cannot grant `iam.manage`).
 */
async function resolveApiKeyActor(
  pool: Pool,
  rawKey: string,
  tenantId: TenantId,
  requestedBranchId: BranchId | undefined,
): Promise<VerifiedActorContext> {
  const row = await withUnscopedAppTransaction(pool, async (client) => {
    const result = await client.query<{
      key_id: string;
      tenant_id: string;
      scopes: string[];
      created_by: string;
    }>('SELECT * FROM iam.resolve_api_key($1, $2)', [hashSecretToken(rawKey), tenantId]);
    return result.rows[0] ?? null;
  });
  if (!row) {
    throw new AppError('UNAUTHORIZED');
  }
  return {
    sessionId: row.key_id,
    apiKeyId: row.key_id,
    userId: parseUserId(row.created_by),
    tenantId: parseTenantId(row.tenant_id),
    ...(requestedBranchId ? { branchId: requestedBranchId } : {}),
    role: 'admin',
    permissions: new Set(row.scopes.filter((scope) => API_KEY_ALLOWED.has(scope))),
    mfaVerifiedAt: null,
    reauthenticatedAt: null,
  };
}

/**
 * Resolves and verifies the server-side actor context from an HTTP request (SEC-001, SEC-002).
 * NEVER trusts X-Tenant-Id from the client without proving an active session + active membership
 * in PostgreSQL via `iam.resolve_verified_session`.
 */
/** Paths that stay usable while the subscription is suspended/canceled (BR-070). */
const SUSPENSION_ALLOWED_PATH_PREFIXES = [
  '/api/v1/subscriptions',
  '/api/v1/iam/',
  '/api/v1/exports',
  '/api/v1/superadmin',
];

/**
 * BR-070: a suspended/canceled tenant keeps read access, exports and the billing/login surface,
 * but every other mutating request is refused with 402. Fails open only when no subscription
 * row exists (legacy tenants behave as a fresh trial).
 */
async function assertSubscriptionAllowsRequest(
  pool: Pool,
  request: Request,
  actor: VerifiedActorContext,
): Promise<void> {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
  const path = new URL(request.url).pathname;
  if (SUSPENSION_ALLOWED_PATH_PREFIXES.some((prefix) => path.startsWith(prefix))) return;
  const res = await pool.query<{ s: string | null }>(
    `SELECT core.tenant_effective_subscription_status($1::uuid) AS s`,
    [actor.tenantId],
  );
  const status = res.rows[0]?.s ?? null;
  if (status === 'suspended' || status === 'canceled') {
    throw new AppError('SUBSCRIPTION_INACTIVE', {
      details: [
        { field: 'subscription', issue: `Subscription is ${status}; writes are blocked (BR-070).` },
      ],
    });
  }
}

export async function resolveRequestActor(
  pool: Pool,
  request: Request,
  clock: Clock = new SystemClock(),
): Promise<VerifiedActorContext> {
  let actor = await resolveRequestActorUnchecked(pool, request, clock);
  if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp') {
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    assertMvpRequestRole(actor, path, request.method);
    if (actor.role !== 'volantius_support' && !path.startsWith('/api/v1/iam/')) {
      const branches = await withTenantTransaction(
        pool,
        { tenantId: actor.tenantId, userId: actor.userId },
        (client) =>
          client.query<{ id: string; status: string }>(
            'SELECT id, status FROM core.branches WHERE tenant_id = $1 AND deleted_at IS NULL',
            [actor.tenantId],
          ),
      );
      const branch = branches.rows[0];
      if (branches.rows.length !== 1 || !branch || branch.status !== 'active') {
        throw new AppError('CONFLICT');
      }
      if (actor.branchId && actor.branchId !== branch.id) throw new AppError('FORBIDDEN');
      actor = { ...actor, branchId: parseBranchId(branch.id) };
    }
  }
  await assertSubscriptionAllowsRequest(pool, request, actor);
  return actor;
}

async function resolveRequestActorUnchecked(
  pool: Pool,
  request: Request,
  clock: Clock,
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

  if (rawToken.startsWith(API_KEY_PREFIX)) {
    return resolveApiKeyActor(pool, rawToken, tenantId, requestedBranchId);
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
  if (!row) {
    throw new AppError('UNAUTHORIZED');
  }
  // Tenant custom roles (`custom_*`) resolve to the most restrictive policy base: branch-scoped,
  // no mandatory MFA by role. Their effective permissions still come ONLY from role_permissions.
  const isCustomRole = !isSystemRole(row.role_code) && row.role_code.startsWith(CUSTOM_ROLE_PREFIX);
  if (!isSystemRole(row.role_code) && !isCustomRole) {
    throw new AppError('UNAUTHORIZED');
  }
  const policyRole: SystemRole = isSystemRole(row.role_code) ? row.role_code : 'receptionist';

  const resolvedBranchId = row.branch_id ? parseBranchId(row.branch_id) : requestedBranchId;

  return {
    sessionId: row.session_id,
    userId: parseUserId(row.user_id),
    tenantId: parseTenantId(row.tenant_id),
    ...(resolvedBranchId ? { branchId: resolvedBranchId } : {}),
    role: policyRole,
    ...(isCustomRole ? { customRoleCode: row.role_code } : {}),
    permissions: new Set(row.permissions),
    mfaVerifiedAt: row.mfa_verified_at,
    reauthenticatedAt: row.reauthenticated_at,
  };
}
