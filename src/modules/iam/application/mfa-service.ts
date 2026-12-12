import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import { SystemClock, type Clock } from '@/shared/kernel/time';
import { verifyStaffPassword } from '../domain/password';
import {
  RECOVERY_CODE_COUNT,
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
} from '../domain/recovery-codes';
import {
  DEFAULT_REAUTH_WINDOW_MS,
  MFA_MANDATORY_ROLES,
  type VerifiedActorContext,
} from '../domain/rbac';
import {
  buildOtpAuthUri,
  decryptSecret,
  encryptSecret,
  generateTotpSecret,
  verifyTotp,
} from '../domain/totp';

export const MFA_MAX_FAILED_ATTEMPTS = 5;
export const MFA_LOCK_MINUTES = 15;
const LOCAL_DEV_KEY = 'barbetheus-local-dev-only-mfa-key-do-not-use';

export const totpCodeSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/),
});
export const reauthSchema = z.object({ password: z.string().min(1).max(128) });

export interface MfaCommandMeta {
  readonly requestId: RequestId;
  readonly clientIp?: string | null;
}

export type MfaLoginState = 'verified' | 'challenge' | 'enrollment_required' | 'not_required';

export interface MfaStatusView {
  readonly state: MfaLoginState;
  readonly enrolled: boolean;
  readonly pendingEnrollment: boolean;
  readonly sessionMfaVerified: boolean;
  readonly roleRequiresMfa: boolean;
  /** Unused one-time recovery codes left (present on status reads and recovery logins). */
  readonly recoveryCodesRemaining?: number;
}

function encryptionKey(): string {
  const env = getServerEnv();
  if (env.MFA_ENCRYPTION_KEY) return env.MFA_ENCRYPTION_KEY;
  if (env.APP_ENV === 'local') return LOCAL_DEV_KEY;
  throw new AppError('SERVICE_UNAVAILABLE', {
    details: [{ issue: 'MFA encryption key is not configured.' }],
  });
}

interface FactorRow {
  readonly id: string;
  readonly status: 'pending' | 'verified';
  readonly secret_ciphertext: string | null;
  readonly last_used_step: string | null;
  readonly failed_attempts: number;
  readonly locked_until: Date | null;
}

async function loadFactor(
  client: PoolClient,
  userId: string,
  status: 'pending' | 'verified',
  lock: boolean,
): Promise<FactorRow | undefined> {
  const res = await client.query<FactorRow>(
    `SELECT id, status, secret_ciphertext, last_used_step::text, failed_attempts, locked_until
     FROM iam.user_mfa_factors
     WHERE user_id = $1 AND factor_type = 'totp' AND status = $2
     ${lock ? 'FOR UPDATE' : ''}`,
    [userId, status],
  );
  return res.rows[0];
}

async function markSession(client: PoolClient, sessionId: string, at: Date, mfa: boolean) {
  await client.query(
    `UPDATE iam.auth_sessions
     SET reauthenticated_at = $2,
         mfa_verified_at = CASE WHEN $3 THEN $2 ELSE mfa_verified_at END
     WHERE id = $1 AND revoked_at IS NULL`,
    [sessionId, at.toISOString(), mfa],
  );
}

/** MFA state used by login/UI: does this user have to enroll or answer a challenge? */
export async function getMfaStatus(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<MfaStatusView> {
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const verified = await loadFactor(client, actor.userId, 'verified', false);
      const pending = await loadFactor(client, actor.userId, 'pending', false);
      const remaining = await countRecoveryCodes(client, actor.userId);
      return {
        ...describeMfaState({
          role: actor.role,
          enrolled: Boolean(verified),
          pendingEnrollment: Boolean(pending),
          sessionMfaVerified: Boolean(actor.mfaVerifiedAt),
        }),
        recoveryCodesRemaining: remaining,
      };
    },
  );
}

async function countRecoveryCodes(client: PoolClient, userId: string): Promise<number> {
  const res = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM iam.mfa_recovery_codes WHERE user_id = $1 AND used_at IS NULL`,
    [userId],
  );
  return Number(res.rows[0]?.n ?? 0);
}

/** Replaces every recovery code with a fresh set; returns the plaintext codes ONCE. */
async function issueRecoveryCodes(
  client: PoolClient,
  userId: string,
  key: string,
): Promise<string[]> {
  await client.query(`DELETE FROM iam.mfa_recovery_codes WHERE user_id = $1`, [userId]);
  const codes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
  for (const code of codes) {
    const normalized = normalizeRecoveryCode(code);
    if (!normalized) throw new AppError('INTERNAL_ERROR');
    await client.query(`INSERT INTO iam.mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)`, [
      userId,
      hashRecoveryCode(normalized, key),
    ]);
  }
  return codes;
}

export function describeMfaState(params: {
  readonly role: string;
  readonly enrolled: boolean;
  readonly pendingEnrollment: boolean;
  readonly sessionMfaVerified: boolean;
}): MfaStatusView {
  const roleRequiresMfa = (MFA_MANDATORY_ROLES as ReadonlySet<string>).has(params.role);
  let state: MfaLoginState;
  if (params.sessionMfaVerified) state = 'verified';
  else if (params.enrolled) state = 'challenge';
  else if (roleRequiresMfa) state = 'enrollment_required';
  else state = 'not_required';
  return { ...params, roleRequiresMfa, state };
}

/** Starts TOTP enrollment. Replaces any abandoned pending factor; refuses if already enrolled. */
export async function beginTotpEnrollment(
  pool: Pool,
  actor: VerifiedActorContext,
  meta: MfaCommandMeta,
): Promise<{ readonly secret: string; readonly otpauthUri: string }> {
  const key = encryptionKey();
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      if (await loadFactor(client, actor.userId, 'verified', true)) {
        throw new AppError('CONFLICT', {
          details: [{ issue: 'A verified authenticator is already enrolled.' }],
        });
      }
      await client.query(
        `DELETE FROM iam.user_mfa_factors
         WHERE user_id = $1 AND factor_type = 'totp' AND status = 'pending'`,
        [actor.userId],
      );
      const profile = await client.query<{ display_name: string }>(
        `SELECT display_name FROM iam.users_profile WHERE id = $1`,
        [actor.userId],
      );
      const secret = generateTotpSecret();
      await client.query(
        `INSERT INTO iam.user_mfa_factors (user_id, factor_type, status, label, secret_ciphertext)
         VALUES ($1, 'totp', 'pending', 'Authenticator app', $2)`,
        [actor.userId, encryptSecret(secret, key)],
      );
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'iam.mfa.enrollment_started',
        targetType: 'user',
        targetId: actor.userId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
      });
      return {
        secret,
        otpauthUri: buildOtpAuthUri({
          secretBase32: secret,
          issuer: 'BARBETHEUS',
          accountLabel: profile.rows[0]?.display_name ?? actor.userId,
        }),
      };
    },
  );
}

type CheckOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'invalid' | 'locked' | 'not_enrolled' };

async function checkCode(
  client: PoolClient,
  actor: VerifiedActorContext,
  status: 'pending' | 'verified',
  code: string,
  now: Date,
  key: string,
): Promise<CheckOutcome & { readonly factorId?: string }> {
  const factor = await loadFactor(client, actor.userId, status, true);
  if (!factor || !factor.secret_ciphertext) return { ok: false, reason: 'not_enrolled' };
  if (factor.locked_until && factor.locked_until.getTime() > now.getTime()) {
    return { ok: false, reason: 'locked' };
  }
  const step = verifyTotp({
    secretBase32: decryptSecret(factor.secret_ciphertext, key),
    code,
    now,
    lastUsedStep: factor.last_used_step === null ? null : Number(factor.last_used_step),
  });
  if (step === null) {
    const attempts = factor.failed_attempts + 1;
    const lock = attempts >= MFA_MAX_FAILED_ATTEMPTS;
    await client.query(
      `UPDATE iam.user_mfa_factors
       SET failed_attempts = $2, locked_until = $3
       WHERE id = $1`,
      [
        factor.id,
        lock ? 0 : attempts,
        lock ? new Date(now.getTime() + MFA_LOCK_MINUTES * 60_000).toISOString() : null,
      ],
    );
    return { ok: false, reason: 'invalid' };
  }
  await client.query(
    `UPDATE iam.user_mfa_factors
     SET last_used_step = $2, failed_attempts = 0, locked_until = NULL
     WHERE id = $1`,
    [factor.id, step],
  );
  return { ok: true, factorId: factor.id };
}

function failure(reason: 'invalid' | 'locked' | 'not_enrolled'): AppError {
  if (reason === 'locked') {
    return new AppError('RATE_LIMITED', {
      details: [{ issue: `Too many failed attempts. Try again in ${MFA_LOCK_MINUTES} minutes.` }],
    });
  }
  if (reason === 'not_enrolled') {
    return new AppError('MFA_REQUIRED', {
      details: [{ issue: 'No authenticator is enrolled for this account.' }],
    });
  }
  return new AppError('UNAUTHORIZED', { details: [{ issue: 'Invalid verification code.' }] });
}

/** Confirms enrollment with the first valid code; also marks the session MFA-verified. */
export async function confirmTotpEnrollment(
  pool: Pool,
  actor: VerifiedActorContext,
  code: string,
  meta: MfaCommandMeta,
  clock: Clock = new SystemClock(),
): Promise<MfaStatusView & { readonly recoveryCodes: readonly string[] }> {
  const key = encryptionKey();
  const now = clock.now();
  let recoveryCodes: string[] = [];
  const outcome = await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await checkCode(client, actor, 'pending', code, now, key);
      if (res.ok && res.factorId) {
        recoveryCodes = await issueRecoveryCodes(client, actor.userId, key);
        await client.query(
          `UPDATE iam.user_mfa_factors SET status = 'verified', verified_at = $2 WHERE id = $1`,
          [res.factorId, now.toISOString()],
        );
        await markSession(client, actor.sessionId, now, true);
      }
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: res.ok ? 'iam.mfa.enrolled' : 'iam.mfa.enrollment_failed',
        targetType: 'user',
        targetId: actor.userId,
        outcome: res.ok ? 'success' : 'denied',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
      });
      return res;
    },
  );
  if (!outcome.ok) throw failure(outcome.reason);
  return {
    ...describeMfaState({
      role: actor.role,
      enrolled: true,
      pendingEnrollment: false,
      sessionMfaVerified: true,
    }),
    recoveryCodes,
    recoveryCodesRemaining: recoveryCodes.length,
  };
}

/** Answers the MFA challenge for the current session (also refreshes reauthentication). */
export async function verifyMfaChallenge(
  pool: Pool,
  actor: VerifiedActorContext,
  code: string,
  meta: MfaCommandMeta,
  clock: Clock = new SystemClock(),
): Promise<MfaStatusView> {
  const key = encryptionKey();
  const now = clock.now();
  const outcome = await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await checkCode(client, actor, 'verified', code, now, key);
      if (res.ok) await markSession(client, actor.sessionId, now, true);
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: res.ok ? 'iam.mfa.verified' : 'iam.mfa.failed',
        targetType: 'session',
        targetId: actor.sessionId,
        outcome: res.ok ? 'success' : 'denied',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: res.ok ? {} : { reason: res.reason },
      });
      return res;
    },
  );
  if (!outcome.ok) throw failure(outcome.reason);
  return describeMfaState({
    role: actor.role,
    enrolled: true,
    pendingEnrollment: false,
    sessionMfaVerified: true,
  });
}

/** Password re-entry for SEC-004 (sensitive actions need reauthentication within 15 min). */
export async function reauthenticateWithPassword(
  pool: Pool,
  actor: VerifiedActorContext,
  password: string,
  meta: MfaCommandMeta,
  clock: Clock = new SystemClock(),
): Promise<{ readonly reauthenticatedAt: string }> {
  const now = clock.now();
  const outcome = await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const cred = await client.query<{
        id: string;
        password_hash: string;
        failed_attempts: number;
        locked_until: Date | null;
      }>(
        `SELECT id, password_hash, failed_attempts, locked_until
         FROM iam.staff_credentials
         WHERE user_id = $1 AND active = true
         FOR UPDATE`,
        [actor.userId],
      );
      const row = cred.rows[0];
      let result: 'ok' | 'invalid' | 'locked' | 'no_password' = 'ok';
      if (!row) {
        result = 'no_password';
      } else if (row.locked_until && row.locked_until.getTime() > now.getTime()) {
        result = 'locked';
      } else if (!verifyStaffPassword(password, row.password_hash)) {
        const attempts = row.failed_attempts + 1;
        const lock = attempts >= MFA_MAX_FAILED_ATTEMPTS;
        await client.query(
          `UPDATE iam.staff_credentials SET failed_attempts = $2, locked_until = $3 WHERE id = $1`,
          [
            row.id,
            lock ? 0 : attempts,
            lock ? new Date(now.getTime() + MFA_LOCK_MINUTES * 60_000).toISOString() : null,
          ],
        );
        result = 'invalid';
      } else {
        await client.query(
          `UPDATE iam.staff_credentials SET failed_attempts = 0, locked_until = NULL WHERE id = $1`,
          [row.id],
        );
        await markSession(client, actor.sessionId, now, false);
      }
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: result === 'ok' ? 'iam.reauth.succeeded' : 'iam.reauth.failed',
        targetType: 'session',
        targetId: actor.sessionId,
        outcome: result === 'ok' ? 'success' : 'denied',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: result === 'ok' ? {} : { reason: result },
      });
      return result;
    },
  );
  if (outcome === 'locked') throw failure('locked');
  if (outcome !== 'ok') {
    throw new AppError('UNAUTHORIZED', { details: [{ issue: 'Invalid password.' }] });
  }
  return { reauthenticatedAt: now.toISOString() };
}

export const recoveryCodeSchema = z.object({ recoveryCode: z.string().trim().min(8).max(24) });

/**
 * Answers the MFA challenge with a one-time recovery code (lost authenticator). Shares the
 * authenticator's failed-attempt lockout so recovery codes cannot be guessed faster than TOTP.
 */
export async function verifyRecoveryCode(
  pool: Pool,
  actor: VerifiedActorContext,
  recoveryCode: string,
  meta: MfaCommandMeta,
  clock: Clock = new SystemClock(),
): Promise<MfaStatusView> {
  const key = encryptionKey();
  const now = clock.now();
  const normalized = normalizeRecoveryCode(recoveryCode);
  let remaining = 0;
  const outcome = await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client): Promise<CheckOutcome> => {
      const factor = await loadFactor(client, actor.userId, 'verified', true);
      let result: CheckOutcome;
      if (!factor) {
        result = { ok: false, reason: 'not_enrolled' };
      } else if (factor.locked_until && factor.locked_until.getTime() > now.getTime()) {
        result = { ok: false, reason: 'locked' };
      } else {
        const used = normalized
          ? await client.query(
              `UPDATE iam.mfa_recovery_codes SET used_at = $3
               WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
               RETURNING id`,
              [actor.userId, hashRecoveryCode(normalized, key), now.toISOString()],
            )
          : null;
        if (used && (used.rowCount ?? 0) > 0) {
          await client.query(
            `UPDATE iam.user_mfa_factors SET failed_attempts = 0, locked_until = NULL WHERE id = $1`,
            [factor.id],
          );
          await markSession(client, actor.sessionId, now, true);
          remaining = await countRecoveryCodes(client, actor.userId);
          result = { ok: true };
        } else {
          const attempts = factor.failed_attempts + 1;
          const lock = attempts >= MFA_MAX_FAILED_ATTEMPTS;
          await client.query(
            `UPDATE iam.user_mfa_factors SET failed_attempts = $2, locked_until = $3 WHERE id = $1`,
            [
              factor.id,
              lock ? 0 : attempts,
              lock ? new Date(now.getTime() + MFA_LOCK_MINUTES * 60_000).toISOString() : null,
            ],
          );
          result = { ok: false, reason: 'invalid' };
        }
      }
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: result.ok ? 'iam.mfa.recovery_used' : 'iam.mfa.recovery_failed',
        targetType: 'session',
        targetId: actor.sessionId,
        outcome: result.ok ? 'success' : 'denied',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: result.ok ? { remaining } : { reason: result.reason },
      });
      return result;
    },
  );
  if (!outcome.ok) throw failure(outcome.reason);
  return {
    ...describeMfaState({
      role: actor.role,
      enrolled: true,
      pendingEnrollment: false,
      sessionMfaVerified: true,
    }),
    recoveryCodesRemaining: remaining,
  };
}

/**
 * Issues a brand-new set of recovery codes (old ones stop working). Requires a verified MFA
 * session and a recent password re-entry (SEC-004).
 */
export async function regenerateRecoveryCodes(
  pool: Pool,
  actor: VerifiedActorContext,
  meta: MfaCommandMeta,
  clock: Clock = new SystemClock(),
): Promise<{ readonly recoveryCodes: readonly string[] }> {
  const key = encryptionKey();
  if (!actor.mfaVerifiedAt) {
    throw new AppError('MFA_REQUIRED');
  }
  if (
    !actor.reauthenticatedAt ||
    clock.now().getTime() - actor.reauthenticatedAt.getTime() > DEFAULT_REAUTH_WINDOW_MS
  ) {
    throw new AppError('REAUTH_REQUIRED');
  }
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      if (!(await loadFactor(client, actor.userId, 'verified', true))) {
        throw new AppError('MFA_REQUIRED', {
          details: [{ issue: 'No authenticator is enrolled for this account.' }],
        });
      }
      const recoveryCodes = await issueRecoveryCodes(client, actor.userId, key);
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'iam.mfa.recovery_regenerated',
        targetType: 'user',
        targetId: actor.userId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
      });
      return { recoveryCodes };
    },
  );
}
