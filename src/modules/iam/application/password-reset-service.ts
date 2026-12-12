import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { AppError } from '@/shared/http/errors';
import type { RequestId, TenantId, UserId } from '@/shared/kernel/ids';
import { SystemClock, type Clock } from '@/shared/kernel/time';
import { MIN_NEW_PASSWORD_LENGTH, hashStaffPassword } from '../domain/password';
import { generateOpaqueSessionToken } from '../domain/session';
import { PASSWORD_RESET_LIMITS, enforceRateLimit } from './rate-limit';

export const PASSWORD_RESET_TTL_MINUTES = 30;

export const passwordResetRequestSchema = z.object({
  email: z.string().trim().email().max(254),
});

export const passwordResetConfirmSchema = z.object({
  token: z.string().trim().min(32).max(128),
  newPassword: z.string().min(MIN_NEW_PASSWORD_LENGTH).max(128),
});

export interface PasswordResetMailer {
  readonly configured: boolean;
  send(input: {
    readonly to: string;
    readonly subject: string;
    readonly textBody: string;
    readonly idempotencyKey: string;
  }): Promise<{ readonly outcome: 'sent' | 'retryable_error' | 'permanent_error' }>;
}

interface ResetMeta {
  readonly requestId: RequestId;
  readonly clientIp?: string | null;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function buildEmail(locale: 'es' | 'en', name: string, link: string) {
  if (locale === 'en') {
    return {
      subject: 'Reset your BARBETHEUS password',
      textBody: `Hi ${name},\n\nUse this link to choose a new password (valid for ${PASSWORD_RESET_TTL_MINUTES} minutes, single use):\n${link}\n\nIf you did not ask for this, ignore this email; your password has not changed.`,
    };
  }
  return {
    subject: 'Restablece tu contraseña de BARBETHEUS',
    textBody: `Hola ${name},\n\nUsa este enlace para elegir una nueva contraseña (vigente ${PASSWORD_RESET_TTL_MINUTES} minutos, un solo uso):\n${link}\n\nSi no lo solicitaste, ignora este correo; tu contraseña no cambió.`,
  };
}

/**
 * Starts a password reset. The caller always gets the same neutral outcome whether or not the
 * email exists (anti-enumeration); abuse is bounded by per-IP and per-email limits.
 * The raw token exists only inside the emailed link; the database keeps its SHA-256.
 */
export async function requestPasswordReset(
  pool: Pool,
  input: z.infer<typeof passwordResetRequestSchema>,
  deps: {
    readonly mailer: PasswordResetMailer;
    readonly appUrl: string;
    readonly locale: 'es' | 'en';
    readonly clock?: Clock;
  },
  meta: ResetMeta,
): Promise<{ readonly accepted: true }> {
  const email = input.email.trim().toLowerCase();
  const clock = deps.clock ?? new SystemClock();
  if (meta.clientIp) {
    await enforceRateLimit(pool, {
      scope: 'pwreset:ip',
      subject: meta.clientIp,
      ...PASSWORD_RESET_LIMITS.requestPerIp,
    });
  }
  await enforceRateLimit(pool, {
    scope: 'pwreset:email',
    subject: email,
    ...PASSWORD_RESET_LIMITS.requestPerEmail,
  });

  const token = generateOpaqueSessionToken();
  const expiresAt = new Date(clock.now().getTime() + PASSWORD_RESET_TTL_MINUTES * 60_000);
  const row = await withUnscopedAppTransaction(pool, async (client) => {
    const res = await client.query<{ user_id: string; tenant_id: string; display_name: string }>(
      'SELECT * FROM iam.create_password_reset($1, $2, $3)',
      [email, hashToken(token), expiresAt.toISOString()],
    );
    return res.rows[0] ?? null;
  });
  if (!row) return { accepted: true };

  await withTenantTransaction(
    pool,
    { tenantId: row.tenant_id as TenantId, userId: row.user_id as UserId },
    async (client) => {
      await recordAuditEvent(client, {
        tenantId: row.tenant_id as TenantId,
        actorUserId: row.user_id as UserId,
        action: 'iam.password_reset.requested',
        targetType: 'user',
        targetId: row.user_id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
      });
    },
  );

  if (!deps.mailer.configured) {
    // Never log the link or the address. Operators must configure Resend to deliver resets.
    console.warn(JSON.stringify({ level: 'warn', event: 'password_reset.mailer_unconfigured' }));
    return { accepted: true };
  }
  const link = `${deps.appUrl.replace(/\/$/, '')}/reset-password#token=${token}`;
  const mail = buildEmail(deps.locale, row.display_name, link);
  try {
    await deps.mailer.send({
      to: email,
      subject: mail.subject,
      textBody: mail.textBody,
      idempotencyKey: `pwreset:${hashToken(token).slice(0, 32)}`,
    });
  } catch {
    console.warn(JSON.stringify({ level: 'warn', event: 'password_reset.mail_failed' }));
  }
  return { accepted: true };
}

/** Redeems a reset token: single use, sets the new password, unlocks the account, revokes sessions. */
export async function confirmPasswordReset(
  pool: Pool,
  input: z.infer<typeof passwordResetConfirmSchema>,
  meta: ResetMeta,
): Promise<{ readonly reset: true }> {
  if (meta.clientIp) {
    await enforceRateLimit(pool, {
      scope: 'pwreset-confirm:ip',
      subject: meta.clientIp,
      ...PASSWORD_RESET_LIMITS.confirmPerIp,
    });
  }
  const newHash = hashStaffPassword(input.newPassword);
  const row = await withUnscopedAppTransaction(pool, async (client) => {
    const res = await client.query<{ user_id: string; tenant_id: string }>(
      'SELECT * FROM iam.redeem_password_reset($1, $2)',
      [hashToken(input.token), newHash],
    );
    return res.rows[0] ?? null;
  });
  if (!row) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'token', issue: 'Reset link is invalid, expired, or already used.' }],
    });
  }
  await withTenantTransaction(
    pool,
    { tenantId: row.tenant_id as TenantId, userId: row.user_id as UserId },
    async (client) => {
      await recordAuditEvent(client, {
        tenantId: row.tenant_id as TenantId,
        actorUserId: row.user_id as UserId,
        action: 'iam.password_reset.completed',
        targetType: 'user',
        targetId: row.user_id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
      });
    },
  );
  return { reset: true };
}
