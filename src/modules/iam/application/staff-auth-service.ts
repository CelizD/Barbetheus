import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { AppError } from '@/shared/http/errors';
import type { TenantId, UserId } from '@/shared/kernel/ids';
import { assertAuthorized, isBranchScopedRole, type VerifiedActorContext } from '../index';
import {
  DUMMY_PASSWORD_HASH,
  MIN_NEW_PASSWORD_LENGTH,
  hashStaffPassword,
  resolveRoleHomePath,
  verifyStaffPasswordAsync,
  type StaffPortalRole,
} from '../domain/password';
import { LOGIN_LIMITS, enforceRateLimit } from './rate-limit';
import { describeMfaState, type MfaLoginState } from './mfa-service';
import { generateOpaqueSessionToken, hashSessionToken } from '../domain/session';

export const staffLoginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128),
});

export const createStaffAccountSchema = z.object({
  branchId: z.string().uuid(),
  displayName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254),
  password: z.string().min(MIN_NEW_PASSWORD_LENGTH).max(128),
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
  readonly roleCode: StaffPortalRole;
  readonly redirectPath: '/admin' | '/reception' | '/barber';
  /** MFA the client must complete before using the session (SEC-005). */
  readonly mfaState: MfaLoginState;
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

export async function authenticateStaffByEmailPassword(
  pool: Pool,
  input: z.infer<typeof staffLoginSchema>,
  context: { readonly clientIp?: string | null } = {},
): Promise<StaffLoginResult> {
  const emailLower = input.email.trim().toLowerCase();

  // Abuse protection (SEC-004): per-IP (when known) and per-email windows, before any scrypt work.
  if (context.clientIp) {
    await enforceRateLimit(pool, {
      scope: 'login:ip',
      subject: context.clientIp,
      ...LOGIN_LIMITS.perIp,
    });
  }
  await enforceRateLimit(pool, {
    scope: 'login:email',
    subject: emailLower,
    ...LOGIN_LIMITS.perEmail,
  });

  const credRes = await pool.query<{
    readonly tenant_id: string;
    readonly user_id: string;
    readonly branch_id: string | null;
    readonly password_hash: string;
    readonly role_code: StaffPortalRole;
    readonly active: boolean;
    readonly display_name: string;
    readonly business_name: string;
    readonly slug: string;
    readonly branch_name: string | null;
  }>(`SELECT * FROM iam.resolve_staff_login_by_email($1)`, [emailLower]);

  const row = credRes.rows[0];
  // Always spend one scrypt verification so unknown emails and wrong passwords take similar time.
  const passwordOk = await verifyStaffPasswordAsync(
    input.password,
    row?.password_hash ?? DUMMY_PASSWORD_HASH,
  );
  if (!row || !row.active) {
    throw new AppError('UNAUTHORIZED', { details: [{ issue: 'Invalid email or password.' }] });
  }

  const lockRes = await pool.query<{ locked_until: Date | null }>(
    `SELECT iam.staff_login_locked_until($1, $2) AS locked_until`,
    [row.tenant_id, row.user_id],
  );
  const lockedUntil = lockRes.rows[0]?.locked_until;
  if (lockedUntil) {
    throw new AppError('RATE_LIMITED', {
      retryAfterSeconds: Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 1000)),
      details: [{ issue: 'Account temporarily locked after repeated failed attempts.' }],
    });
  }
  if (!passwordOk) {
    await pool.query(`SELECT iam.staff_login_register_failure($1, $2)`, [
      row.tenant_id,
      row.user_id,
    ]);
    throw new AppError('UNAUTHORIZED', { details: [{ issue: 'Invalid email or password.' }] });
  }
  await pool.query(`SELECT iam.staff_login_register_success($1, $2)`, [row.tenant_id, row.user_id]);

  const sessionToken = generateOpaqueSessionToken();
  const tokenHash = hashSessionToken(sessionToken);
  const nowIso = new Date().toISOString();
  const sessionBranchId = isBranchScopedRole(row.role_code) ? row.branch_id : null;
  const expiresIso = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();

  const enrolled = await withTenantTransaction(
    pool,
    { tenantId: row.tenant_id as TenantId, userId: row.user_id as UserId },
    async (client) => {
      await client.query(
        // Branch-scoped roles are pinned to their credential branch (SEC-002). MFA is NOT
        // marked verified here: the password proves only the first factor (SEC-005).
        `INSERT INTO iam.auth_sessions (tenant_id, user_id, branch_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at)
         VALUES ($1, $2, $3, $4, NULL, $5, $6)`,
        [row.tenant_id, row.user_id, sessionBranchId, tokenHash, nowIso, expiresIso],
      );
      const factor = await client.query(
        `SELECT 1 FROM iam.user_mfa_factors
         WHERE user_id = $1 AND factor_type = 'totp' AND status = 'verified'`,
        [row.user_id],
      );
      return (factor.rowCount ?? 0) > 0;
    },
  );
  const mfa = describeMfaState({
    role: row.role_code,
    enrolled,
    pendingEnrollment: false,
    sessionMfaVerified: false,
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
    mfaState: mfa.state,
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
): Promise<StaffAccountSummary> {
  assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId });

  const emailLower = input.email.trim().toLowerCase();
  const passwordHash = hashStaffPassword(input.password);
  const newUserId = randomUUID();

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const branchCheck = await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM core.branches WHERE id = $1`,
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

      try {
        await client.query(
          `INSERT INTO iam.staff_credentials (tenant_id, user_id, branch_id, email, password_hash, role_code, active)
           VALUES ($1, $2, $3, $4, $5, $6, true)`,
          [actor.tenantId, newUserId, branch.id, emailLower, passwordHash, input.roleCode],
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
             tenant_id, branch_id, display_name, chair_label, specialization, experience_years, bio, characteristics
           )
           VALUES ($1, $2, $3, $4, $5, 1, '', '[]'::jsonb)`,
          [actor.tenantId, branch.id, input.displayName, input.chairLabel, input.specialization],
        );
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
