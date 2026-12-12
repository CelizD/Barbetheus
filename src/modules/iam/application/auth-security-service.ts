import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import { SystemClock, type Clock } from '@/shared/kernel/time';
import { verifyStaffPassword } from '../domain/password';
import {
  DEFAULT_REAUTH_WINDOW_MS,
  assertInteractiveSession,
  type VerifiedActorContext,
} from '../domain/rbac';
import {
  buildOtpAuthUri,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  verifyTotpCode,
} from '../domain/totp';

/** Brute-force policy (SEC-004). Keys are hashed so no e-mail/IP is stored in clear text. */
export interface ThrottlePolicy {
  readonly maxFailures: number;
  readonly windowSeconds: number;
  readonly lockSeconds: number;
}

export const LOGIN_EMAIL_POLICY: ThrottlePolicy = {
  maxFailures: 5,
  windowSeconds: 15 * 60,
  lockSeconds: 15 * 60,
};
export const LOGIN_IP_POLICY: ThrottlePolicy = {
  maxFailures: 40,
  windowSeconds: 15 * 60,
  lockSeconds: 15 * 60,
};
export const RECOVERY_POLICY: ThrottlePolicy = {
  maxFailures: 5,
  windowSeconds: 60 * 60,
  lockSeconds: 60 * 60,
};
export const REAUTH_POLICY: ThrottlePolicy = {
  maxFailures: 5,
  windowSeconds: 15 * 60,
  lockSeconds: 15 * 60,
};

export function throttleKey(scope: string, value: string): string {
  const digest = createHash('sha256').update(value.trim().toLowerCase(), 'utf8').digest('hex');
  return `${scope}:${digest}`;
}

/** First hop of X-Forwarded-For, bounded; null when absent so callers can skip IP throttling. */
export function clientIpFromHeaders(headers: Headers): string | null {
  const forwarded = headers.get('x-forwarded-for');
  const first = forwarded?.split(',')[0]?.trim();
  return first && first.length <= 64 ? first : null;
}

export async function assertNotThrottled(pool: Pool, keys: readonly string[]): Promise<void> {
  const lockedUntil = await withUnscopedAppTransaction(pool, async (client) => {
    let latest: Date | null = null;
    for (const key of keys) {
      const res = await client.query<{ locked: Date | null }>(
        'SELECT iam.throttle_locked_until($1) AS locked',
        [key],
      );
      const value = res.rows[0]?.locked ?? null;
      if (value && (!latest || value > latest)) latest = value;
    }
    return latest;
  });
  if (lockedUntil) {
    const retryAfter = Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 1000));
    throw new AppError('RATE_LIMITED', {
      details: [{ issue: `Too many attempts. Retry after ${retryAfter} seconds.` }],
    });
  }
}

export async function registerThrottleFailure(
  pool: Pool,
  key: string,
  policy: ThrottlePolicy,
): Promise<void> {
  await withUnscopedAppTransaction(pool, async (client) => {
    await client.query('SELECT iam.throttle_register_failure($1, $2, $3, $4)', [
      key,
      policy.maxFailures,
      policy.windowSeconds,
      policy.lockSeconds,
    ]);
  });
}

export async function resetThrottle(pool: Pool, key: string): Promise<void> {
  await withUnscopedAppTransaction(pool, async (client) => {
    await client.query('SELECT iam.throttle_reset($1)', [key]);
  });
}

// ---------------------------------------------------------------------------
// TOTP (SEC-005)
// ---------------------------------------------------------------------------

export function getMfaEncryptionKey(): string {
  const env = getServerEnv();
  if (env.MFA_ENCRYPTION_KEY) return env.MFA_ENCRYPTION_KEY;
  if (env.APP_ENV === 'production') {
    throw new AppError('SERVICE_UNAVAILABLE', {
      details: [{ issue: 'MFA_ENCRYPTION_KEY is not configured.' }],
    });
  }
  return 'barbetheus-local-dev-mfa-key';
}

export const totpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/u, 'Expected a 6-digit code.');

interface FactorRow {
  readonly id: string;
  readonly secret_encrypted: string;
  readonly last_used_step: string | null;
}

async function loadFactor(
  client: PoolClient,
  userId: string,
  status: 'verified' | 'pending',
): Promise<FactorRow | null> {
  const res = await client.query<FactorRow>('SELECT * FROM iam.mfa_get_factor($1, $2)', [
    userId,
    status,
  ]);
  return res.rows[0] ?? null;
}

export async function userHasVerifiedTotp(client: PoolClient, userId: string): Promise<boolean> {
  return (await loadFactor(client, userId, 'verified')) !== null;
}

/**
 * Verifies a TOTP code for the user's verified factor and atomically consumes its time step
 * so the same code cannot be replayed. Returns false for wrong, expired or replayed codes.
 */
export async function verifyUserTotp(
  client: PoolClient,
  userId: string,
  code: string,
  clock: Clock = new SystemClock(),
): Promise<boolean> {
  const factor = await loadFactor(client, userId, 'verified');
  if (!factor) return false;
  return consumeCode(client, factor, code, false, clock);
}

async function consumeCode(
  client: PoolClient,
  factor: FactorRow,
  code: string,
  confirm: boolean,
  clock: Clock,
): Promise<boolean> {
  const secret = decryptTotpSecret(factor.secret_encrypted, getMfaEncryptionKey());
  const step = verifyTotpCode({
    base32Secret: secret,
    code,
    timeMs: clock.now().getTime(),
    lastUsedStep: factor.last_used_step === null ? null : Number(factor.last_used_step),
  });
  if (step === null) return false;
  const res = await client.query<{ ok: boolean }>('SELECT iam.mfa_consume_step($1, $2, $3) AS ok', [
    factor.id,
    step,
    confirm,
  ]);
  return res.rows[0]?.ok === true;
}

function assertRecentReauth(actor: VerifiedActorContext, clock: Clock): void {
  const at = actor.reauthenticatedAt;
  if (!at || clock.now().getTime() - at.getTime() > DEFAULT_REAUTH_WINDOW_MS) {
    throw new AppError('REAUTH_REQUIRED');
  }
}

export async function getMfaStatus(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<{ readonly enrolled: boolean; readonly sessionMfaVerified: boolean }> {
  assertInteractiveSession(actor);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => ({
      enrolled: await userHasVerifiedTotp(client, actor.userId),
      sessionMfaVerified: Boolean(actor.mfaVerifiedAt),
    }),
  );
}

export async function beginTotpEnrollment(
  pool: Pool,
  actor: VerifiedActorContext,
  clock: Clock = new SystemClock(),
): Promise<{ readonly secret: string; readonly otpauthUri: string }> {
  assertInteractiveSession(actor);
  // A stolen session alone must not be able to bind an attacker-controlled authenticator.
  assertRecentReauth(actor, clock);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const email = await client.query<{ email: string }>(
        'SELECT email FROM iam.staff_credentials WHERE user_id = $1 LIMIT 1',
        [actor.userId],
      );
      const accountName = email.rows[0]?.email ?? actor.userId;
      const secret = generateTotpSecret();
      try {
        await client.query('SELECT iam.mfa_begin_enrollment($1, $2, $3)', [
          actor.userId,
          'Authenticator app',
          encryptTotpSecret(secret, getMfaEncryptionKey()),
        ]);
      } catch (error) {
        if (error instanceof Error && error.message.includes('mfa_already_enrolled')) {
          throw new AppError('CONFLICT', {
            details: [{ issue: 'An authenticator is already enrolled for this account.' }],
          });
        }
        throw error;
      }
      return {
        secret,
        otpauthUri: buildOtpAuthUri({
          issuer: 'BARBETHEUS',
          accountName,
          base32Secret: secret,
        }),
      };
    },
  );
}

export async function confirmTotpEnrollment(
  pool: Pool,
  actor: VerifiedActorContext,
  code: string,
  clock: Clock = new SystemClock(),
): Promise<{ readonly verified: true }> {
  assertInteractiveSession(actor);
  const throttle = throttleKey('mfa', actor.userId);
  await assertNotThrottled(pool, [throttle]);

  const ok = await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const pending = await loadFactor(client, actor.userId, 'pending');
      if (!pending) return false;
      const valid = await consumeCode(client, pending, code, true, clock);
      if (valid) {
        // The proof-of-possession just given upgrades the CURRENT session to MFA-verified.
        await client.query(
          'UPDATE iam.auth_sessions SET mfa_verified_at = $2 WHERE id = $1 AND revoked_at IS NULL',
          [actor.sessionId, clock.now().toISOString()],
        );
      }
      return valid;
    },
  );

  if (!ok) {
    await registerThrottleFailure(pool, throttle, REAUTH_POLICY);
    throw new AppError('UNAUTHORIZED', {
      details: [{ field: 'code', issue: 'Invalid or expired verification code.' }],
    });
  }
  await resetThrottle(pool, throttle);
  return { verified: true };
}

export const reauthSchema = z.object({
  password: z.string().min(1).max(128),
  totpCode: totpCodeSchema.optional(),
});

/**
 * Password (+ TOTP when enrolled) re-verification for the CURRENT session. Refreshes
 * `reauthenticated_at` and, when a valid TOTP was supplied, `mfa_verified_at` (SEC-004, SEC-005).
 */
export async function reauthenticateSession(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof reauthSchema>,
  clock: Clock = new SystemClock(),
): Promise<{ readonly reauthenticatedAt: string; readonly mfaVerified: boolean }> {
  assertInteractiveSession(actor);
  const throttle = throttleKey('reauth', actor.userId);
  await assertNotThrottled(pool, [throttle]);

  const result = await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const cred = await client.query<{ password_hash: string }>(
        'SELECT password_hash FROM iam.staff_credentials WHERE user_id = $1 AND active = true LIMIT 1',
        [actor.userId],
      );
      const hash = cred.rows[0]?.password_hash;
      if (!hash || !verifyStaffPassword(input.password, hash)) return 'bad_password' as const;

      const enrolled = await userHasVerifiedTotp(client, actor.userId);
      let mfaOk = Boolean(actor.mfaVerifiedAt);
      if (input.totpCode) {
        if (!(await verifyUserTotp(client, actor.userId, input.totpCode, clock))) {
          return 'bad_totp' as const;
        }
        mfaOk = true;
      } else if (enrolled && !mfaOk) {
        return 'totp_required' as const;
      }

      const nowIso = clock.now().toISOString();
      await client.query(
        `UPDATE iam.auth_sessions
         SET reauthenticated_at = $2,
             mfa_verified_at = CASE WHEN $3::boolean THEN $2::timestamptz ELSE mfa_verified_at END
         WHERE id = $1 AND revoked_at IS NULL`,
        [actor.sessionId, nowIso, mfaOk],
      );
      return { reauthenticatedAt: nowIso, mfaVerified: mfaOk };
    },
  );

  if (result === 'totp_required') {
    throw new AppError('MFA_REQUIRED', {
      details: [{ field: 'totpCode', issue: 'A 6-digit authenticator code is required.' }],
    });
  }
  if (result === 'bad_password' || result === 'bad_totp') {
    await registerThrottleFailure(pool, throttle, REAUTH_POLICY);
    throw new AppError('UNAUTHORIZED', {
      details: [{ issue: 'Invalid credentials.' }],
    });
  }
  await resetThrottle(pool, throttle);
  return result;
}
