import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import { createRequestId, type RequestId, type TenantId, type UserId } from '@/shared/kernel/ids';
import { assertAuthorized, type VerifiedActorContext } from '../index';
import {
  hashStaffPassword,
  newPasswordSchema,
  resolveRoleHomePath,
  verifyStaffPassword,
  type StaffPortalRole,
} from '../domain/password';
import { isAllowedPlatformUser } from '../domain/platform-operator';
import { generateOpaqueSessionToken, hashSessionToken } from '../domain/session';
import {
  LOGIN_EMAIL_POLICY,
  LOGIN_IP_POLICY,
  assertNotThrottled,
  registerThrottleFailure,
  resetThrottle,
  throttleKey,
  totpCodeSchema,
  userHasVerifiedTotp,
  verifyUserTotp,
} from './auth-security-service';

export const staffLoginSchema = z.object({
  email: z.string().trim().email().max(254),
  // Legacy accounts may predate the password policy: accept any non-empty value at login.
  password: z.string().min(1).max(128),
  totpCode: totpCodeSchema.optional(),
});

export const createStaffAccountSchema = z.object({
  branchId: z.string().uuid(),
  displayName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254),
  password: newPasswordSchema,
  roleCode: z.enum(['barber', 'receptionist', 'manager']),
  chairLabel: z.string().trim().min(1).max(40).default('Silla 1'),
  specialization: z.string().trim().min(2).max(160).default('Corte clásico & barba'),
});

export interface StaffLoginResult {
  readonly sessionToken: string;
  readonly tenantId: string;
  readonly branchId: string | null;
  readonly branchName: string | null;
  readonly businessName: string;
  readonly slug: string;
  readonly userId: string;
  readonly displayName: string;
  readonly roleCode: StaffPortalRole | 'volantius_support';
  readonly redirectPath: '/admin' | '/reception' | '/barber' | '/superadmin';
  readonly mfaVerified: boolean;
}

export interface StaffAccountSummary {
  readonly userId: string;
  readonly displayName: string;
  readonly email: string;
  readonly roleCode: StaffPortalRole;
  readonly branchId: string | null;
  readonly branchName: string | null;
  readonly active: boolean;
}

/**
 * Fixed scrypt hash used to burn the same CPU time when the e-mail is unknown, so response time
 * does not reveal whether an account exists (user-enumeration defence).
 */
let decoyHash: string | null = null;
function getDecoyHash(): string {
  decoyHash ??= hashStaffPassword(`decoy-${randomUUID()}`);
  return decoyHash;
}

export interface LoginContext {
  /** Client IP (first X-Forwarded-For hop) for coarse per-IP throttling; null skips it. */
  readonly clientIp?: string | null;
}

/**
 * Creates an opaque, server-verifiable session. `mfaVerified` is true ONLY when a second factor
 * was actually proven for this session (SEC-005); password proof always sets reauthenticated_at.
 */
export async function issueStaffSession(
  pool: Pool,
  params: {
    readonly tenantId: string;
    readonly userId: string;
    readonly mfaVerified: boolean;
    /** False for possession-only logins (magic link): they must not unlock password-gated actions. */
    readonly reauthenticated?: boolean;
  },
): Promise<string> {
  const sessionToken = generateOpaqueSessionToken();
  const tokenHash = hashSessionToken(sessionToken);
  const nowIso = new Date().toISOString();
  const expiresIso = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();

  await withTenantTransaction(
    pool,
    { tenantId: params.tenantId as TenantId, userId: params.userId as UserId },
    async (client) => {
      const credential = await client.query(
        `SELECT sc.user_id FROM iam.staff_credentials sc
         JOIN iam.memberships m ON m.tenant_id = sc.tenant_id AND m.user_id = sc.user_id
         WHERE sc.tenant_id = $1 AND sc.user_id = $2 AND sc.active AND m.status = 'active'
         FOR UPDATE OF sc`,
        [params.tenantId, params.userId],
      );
      if (credential.rowCount !== 1) throw new AppError('UNAUTHORIZED');
      await client.query(
        `INSERT INTO iam.auth_sessions (tenant_id, user_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          params.tenantId,
          params.userId,
          tokenHash,
          params.mfaVerified ? nowIso : null,
          params.reauthenticated === false ? null : nowIso,
          expiresIso,
        ],
      );
    },
  );
  return sessionToken;
}

export async function authenticateStaffByEmailPassword(
  pool: Pool,
  input: z.infer<typeof staffLoginSchema>,
  context: LoginContext = {},
): Promise<StaffLoginResult> {
  const emailLower = input.email.trim().toLowerCase();
  const emailKey = throttleKey('login:email', emailLower);
  const ipKey = context.clientIp ? throttleKey('login:ip', context.clientIp) : null;
  const throttleKeys = ipKey ? [emailKey, ipKey] : [emailKey];

  await assertNotThrottled(pool, throttleKeys);

  const credRes = await pool.query<{
    readonly tenant_id: string;
    readonly user_id: string;
    readonly branch_id: string | null;
    readonly password_hash: string;
    readonly role_code: StaffPortalRole | 'volantius_support';
    readonly active: boolean;
    readonly display_name: string;
    readonly business_name: string;
    readonly slug: string;
    readonly branch_name: string | null;
  }>(`SELECT * FROM iam.resolve_staff_login_by_email($1)`, [emailLower]);

  const row = credRes.rows[0];
  // Always run exactly one scrypt verification, whether or not the account exists.
  const passwordOk = verifyStaffPassword(input.password, row?.password_hash ?? getDecoyHash());

  const fail = async (): Promise<never> => {
    await registerThrottleFailure(pool, emailKey, LOGIN_EMAIL_POLICY);
    if (ipKey) await registerThrottleFailure(pool, ipKey, LOGIN_IP_POLICY);
    throw new AppError('UNAUTHORIZED', {
      details: [{ issue: 'Invalid email or password.' }],
    });
  };

  if (
    !row ||
    !row.active ||
    !passwordOk ||
    (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp' &&
      row.role_code === 'manager')
  ) {
    return fail();
  }

  if (
    row.role_code === 'volantius_support' &&
    (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp' ||
      !isAllowedPlatformUser(row.user_id, process.env.BARBETHEUS_PLATFORM_ADMIN_USER_IDS))
  )
    return fail();
  if (row.role_code === 'volantius_support') {
    const membership = await withTenantTransaction(
      pool,
      { tenantId: row.tenant_id as TenantId, userId: row.user_id as UserId },
      (client) =>
        client.query(
          `SELECT m.id FROM iam.memberships m JOIN iam.roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id
         WHERE m.user_id = $1 AND m.tenant_id = $2 AND m.status = 'active' AND r.code = 'volantius_support'
         AND r.is_system AND NOT EXISTS (SELECT 1 FROM core.saas_subscriptions s WHERE s.tenant_id = m.tenant_id AND s.manual_valid_until IS NOT NULL)`,
          [row.user_id, row.tenant_id],
        ),
    );
    if (membership.rowCount !== 1) return fail();
  }

  // Second factor: required whenever the user has a verified authenticator.
  const enrolled = await withTenantTransaction(
    pool,
    { tenantId: row.tenant_id as TenantId, userId: row.user_id as UserId },
    (client) => userHasVerifiedTotp(client, row.user_id),
  );
  let mfaVerified = false;
  if (enrolled) {
    if (!input.totpCode) {
      throw new AppError('MFA_REQUIRED', {
        details: [{ field: 'totpCode', issue: 'A 6-digit authenticator code is required.' }],
      });
    }
    const code = input.totpCode;
    const codeOk = await withTenantTransaction(
      pool,
      { tenantId: row.tenant_id as TenantId, userId: row.user_id as UserId },
      (client) => verifyUserTotp(client, row.user_id, code),
    );
    if (!codeOk) {
      return fail();
    }
    mfaVerified = true;
  }

  await resetThrottle(pool, emailKey);
  const sessionToken = await issueStaffSession(pool, {
    tenantId: row.tenant_id,
    userId: row.user_id,
    mfaVerified,
  });

  return {
    sessionToken,
    tenantId: row.tenant_id,
    branchId: row.branch_id,
    branchName: row.branch_name,
    businessName: row.business_name,
    slug: row.slug,
    userId: row.user_id,
    displayName: row.display_name,
    roleCode: row.role_code,
    redirectPath: resolveRoleHomePath(row.role_code),
    mfaVerified,
  };
}

export async function listBranchStaff(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<readonly StaffAccountSummary[]> {
  assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        readonly user_id: string;
        readonly display_name: string;
        readonly email: string;
        readonly role_code: StaffPortalRole;
        readonly branch_id: string | null;
        readonly branch_name: string | null;
        readonly active: boolean;
      }>(
        `SELECT sc.user_id, up.display_name, sc.email, sc.role_code, sc.branch_id,
                b.name AS branch_name, sc.active
         FROM iam.staff_credentials sc
         JOIN iam.users_profile up ON up.id = sc.user_id
         LEFT JOIN core.branches b ON b.tenant_id = sc.tenant_id AND b.id = sc.branch_id
         ORDER BY sc.created_at ASC`,
      );
      return res.rows.map((r) => ({
        userId: r.user_id,
        displayName: r.display_name,
        email: r.email,
        roleCode: r.role_code,
        branchId: r.branch_id,
        branchName: r.branch_name,
        active: r.active,
      }));
    },
  );
}

export async function createBranchStaffAccount(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof createStaffAccountSchema>,
  requestId: RequestId = createRequestId(),
): Promise<StaffAccountSummary> {
  assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId });

  const emailLower = input.email.trim().toLowerCase();
  const passwordHash = hashStaffPassword(input.password);
  const newUserId = randomUUID();

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const contract = await client.query<{ manual: boolean }>(
        'SELECT manual_valid_until IS NOT NULL AS manual FROM core.saas_subscriptions WHERE tenant_id = $1',
        [actor.tenantId],
      );
      const mvp =
        resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp' ||
        Boolean(contract.rows[0]?.manual);
      if (mvp && (actor.role !== 'owner' || input.roleCode === 'manager')) {
        throw new AppError('FORBIDDEN');
      }
      const branchCheck = await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM core.branches WHERE id = $1 AND status = 'active' AND deleted_at IS NULL`,
        [input.branchId],
      );
      const branch = branchCheck.rows[0];
      if (!branch) {
        throw new AppError('NOT_FOUND', { details: [{ issue: 'Branch not found.' }] });
      }

      const roleCheck = await client.query<{ id: string }>(
        `SELECT id FROM iam.roles WHERE code = $1`,
        [input.roleCode],
      );
      const role = roleCheck.rows[0];
      if (!role) {
        throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Role not found.' }] });
      }

      await client.query(`INSERT INTO iam.users_profile (id, display_name) VALUES ($1, $2)`, [
        newUserId,
        input.displayName,
      ]);

      await client.query(
        `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status)
         VALUES ($1, $2, $3, 'active')`,
        [actor.tenantId, newUserId, role.id],
      );

      let resourceId: string | null = null;
      if (mvp && input.roleCode === 'barber') {
        const resource = await client.query<{ id: string }>(
          `INSERT INTO core.resources (tenant_id, branch_id, resource_type, name)
           VALUES ($1, $2, 'barber', $3) RETURNING id`,
          [actor.tenantId, branch.id, input.displayName],
        );
        resourceId = resource.rows[0]?.id ?? null;
        if (!resourceId) throw new AppError('INTERNAL_ERROR');
      }
      try {
        await client.query(
          `INSERT INTO iam.staff_credentials (tenant_id, user_id, branch_id, email, password_hash, role_code, active, resource_id)
           VALUES ($1, $2, $3, $4, $5, $6, true, $7)`,
          [
            actor.tenantId,
            newUserId,
            branch.id,
            emailLower,
            passwordHash,
            input.roleCode,
            resourceId,
          ],
        );
      } catch (err: unknown) {
        if ((err as { code?: string }).code === '23505') {
          throw new AppError('CONFLICT', {
            details: [{ field: 'email', issue: 'Email is already registered.' }],
          });
        }
        throw err;
      }

      if (input.roleCode === 'barber') {
        await client.query(
          `INSERT INTO catalog.barber_profiles (
             tenant_id, branch_id, display_name, chair_label, specialization, experience_years, bio, characteristics, resource_id
           )
           VALUES ($1, $2, $3, $4, $5, 1, '', '[]'::jsonb, $6)`,
          [
            actor.tenantId,
            branch.id,
            input.displayName,
            input.chairLabel,
            input.specialization,
            resourceId,
          ],
        );
      }

      if (mvp) {
        await recordAuditEvent(client, {
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          action: 'iam.staff.created',
          targetType: 'staff',
          targetId: newUserId,
          outcome: 'success',
          requestId,
          metadata: { roleCode: input.roleCode },
        });
      }
      return {
        userId: newUserId,
        displayName: input.displayName,
        email: emailLower,
        roleCode: input.roleCode,
        branchId: branch.id,
        branchName: branch.name,
        active: true,
      };
    },
  );
}

export const setStaffActiveSchema = z
  .object({
    userId: z.string().uuid(),
    active: z.boolean(),
  })
  .strict();

export async function setStaffActive(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof setStaffActiveSchema>,
  requestId: RequestId,
) {
  if (
    resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp' ||
    actor.role !== 'owner' ||
    actor.userId === input.userId
  ) {
    throw new AppError('FORBIDDEN');
  }
  assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const result = await client.query<{
        resource_id: string | null;
        role_code: string;
        active: boolean;
      }>(
        `SELECT resource_id, role_code, active FROM iam.staff_credentials
         WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE`,
        [actor.tenantId, input.userId],
      );
      const staff = result.rows[0];
      if (!staff) throw new AppError('NOT_FOUND');
      if (!['barber', 'receptionist'].includes(staff.role_code)) throw new AppError('FORBIDDEN');
      if (staff.active === input.active) return { userId: input.userId, active: input.active };
      if (input.active && staff.role_code === 'barber' && !staff.resource_id) {
        throw new AppError('CONFLICT');
      }
      const membership = await client.query(
        `UPDATE iam.memberships SET status = $3
         WHERE tenant_id = $1 AND user_id = $2 AND status IN ('active', 'suspended')`,
        [actor.tenantId, input.userId, input.active ? 'active' : 'suspended'],
      );
      if (membership.rowCount !== 1) throw new AppError('CONFLICT');
      await client.query(
        'UPDATE iam.staff_credentials SET active = $3 WHERE tenant_id = $1 AND user_id = $2',
        [actor.tenantId, input.userId, input.active],
      );
      await client.query(
        'UPDATE iam.auth_sessions SET revoked_at = now() WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL',
        [actor.tenantId, input.userId],
      );
      await client.query(
        'UPDATE iam.auth_action_tokens SET consumed_at = now() WHERE tenant_id = $1 AND user_id = $2 AND consumed_at IS NULL',
        [actor.tenantId, input.userId],
      );
      if (staff.resource_id) {
        await client.query(
          'UPDATE core.resources SET active = $3 WHERE tenant_id = $1 AND id = $2',
          [actor.tenantId, staff.resource_id, input.active],
        );
        await client.query(
          'UPDATE catalog.barber_profiles SET active = $3 WHERE tenant_id = $1 AND resource_id = $2',
          [actor.tenantId, staff.resource_id, input.active],
        );
      }
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: input.active ? 'iam.staff.activated' : 'iam.staff.deactivated',
        targetType: 'staff',
        targetId: input.userId,
        outcome: 'success',
        requestId,
        metadata: { roleCode: staff.role_code },
      });
      return { userId: input.userId, active: input.active };
    },
  );
}
