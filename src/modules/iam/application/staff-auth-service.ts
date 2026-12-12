import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { AppError } from '@/shared/http/errors';
import type { TenantId, UserId } from '@/shared/kernel/ids';
import { assertAuthorized, type VerifiedActorContext } from '../index';
import {
  hashStaffPassword,
  newPasswordSchema,
  resolveRoleHomePath,
  verifyStaffPassword,
  type StaffPortalRole,
} from '../domain/password';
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
  readonly roleCode: StaffPortalRole;
  readonly redirectPath: '/admin' | '/reception' | '/barber';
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
    readonly role_code: StaffPortalRole;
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

  if (!row || !row.active || !passwordOk) {
    return fail();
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
