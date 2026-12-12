import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { AppError } from '@/shared/http/errors';
import type { TenantId, UserId } from '@/shared/kernel/ids';
import { hashStaffPassword, newPasswordSchema } from '../domain/password';
import { encryptTotpSecret } from '../domain/totp';
import {
  generateActionToken,
  generateScopedApiKey,
  hashSecretToken,
  validateWebhookEndpointUrl,
} from '../domain/security-tokens';
import {
  API_KEY_SCOPES,
  assertAuthorized,
  assertInteractiveSession,
  type VerifiedActorContext,
} from '../index';
import {
  RECOVERY_POLICY,
  getMfaEncryptionKey,
  assertNotThrottled,
  registerThrottleFailure,
  resetThrottle,
  throttleKey,
  totpCodeSchema,
  userHasVerifiedTotp,
  verifyUserTotp,
} from './auth-security-service';
import { issueStaffSession } from './staff-auth-service';

/** Event types the platform really emits to audit.outbox_events (payloads carry ids/amounts, never PII). */
export const OUTBOUND_WEBHOOK_EVENTS = [
  'appointment.confirmed',
  'appointment.rescheduled',
  'booking.waitlist.slot_offered',
  'sale.paid',
  'sale.refunded',
] as const;

export const recoveryRequestSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('request_reset'),
    email: z.string().trim().email().max(254),
  }),
  z.object({
    action: z.literal('request_magic_link'),
    email: z.string().trim().email().max(254),
  }),
  z.object({
    action: z.literal('confirm_reset'),
    email: z.string().trim().email().max(254),
    token: z.string().trim().min(16).max(128),
    newPassword: newPasswordSchema,
  }),
  z.object({
    action: z.literal('confirm_magic_link'),
    email: z.string().trim().email().max(254),
    token: z.string().trim().min(16).max(128),
    totpCode: totpCodeSchema.optional(),
  }),
]);

export const apiKeyActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    name: z.string().trim().min(2).max(120),
    scopes: z
      .array(z.enum(API_KEY_SCOPES))
      .min(1)
      .max(API_KEY_SCOPES.length)
      .default(['booking.read']),
  }),
  z.object({
    action: z.literal('revoke'),
    apiKeyId: z.string().uuid(),
  }),
]);

export const outboundWebhookSchema = z.object({
  name: z.string().trim().min(2).max(120),
  targetUrl: z.string().trim().url().max(500),
  events: z
    .array(z.enum(OUTBOUND_WEBHOOK_EVENTS))
    .min(1)
    .max(OUTBOUND_WEBHOOK_EVENTS.length)
    .default(['sale.paid']),
});

export async function listActiveSessions(pool: Pool, actor: VerifiedActorContext) {
  assertInteractiveSession(actor);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        readonly id: string;
        readonly user_id: string;
        readonly mfa_verified_at: Date | null;
        readonly expires_at: Date;
        readonly revoked_at: Date | null;
        readonly created_at: Date;
      }>(
        `SELECT id, user_id, mfa_verified_at, expires_at, revoked_at, created_at
         FROM iam.auth_sessions
         WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
         ORDER BY created_at DESC`,
        [actor.userId],
      );
      return res.rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        mfaVerified: Boolean(r.mfa_verified_at),
        expiresAt: r.expires_at.toISOString(),
        createdAt: r.created_at.toISOString(),
      }));
    },
  );
}

export async function revokeSessionById(
  pool: Pool,
  actor: VerifiedActorContext,
  sessionId: string,
) {
  assertInteractiveSession(actor);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const upd = await client.query<{ readonly id: string }>(
        `UPDATE iam.auth_sessions
         SET revoked_at = now()
         WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
         RETURNING id`,
        [sessionId, actor.userId],
      );
      if (upd.rows.length === 0) {
        throw new AppError('NOT_FOUND', { details: [{ issue: 'Active session not found.' }] });
      }
      return { id: sessionId, revoked: true };
    },
  );
}

export interface RecoveryEmail {
  readonly to: string;
  readonly subject: string;
  readonly textBody: string;
  readonly idempotencyKey: string;
}

export interface RecoveryContext {
  readonly clientIp?: string | null;
  readonly appUrl: string;
  readonly locale?: 'es' | 'en';
}

export type RecoveryResult =
  | {
      readonly kind: 'accepted';
      readonly body: { readonly accepted: true; readonly devToken?: string };
      /** Deferred side effect (e-mail). The caller schedules it AFTER responding so latency is uniform. */
      readonly deliver: ((send: (email: RecoveryEmail) => Promise<void>) => Promise<void>) | null;
    }
  | { readonly kind: 'password_updated'; readonly body: { readonly passwordUpdated: true } }
  | { readonly kind: 'session'; readonly body: Record<string, unknown> };

function buildRecoveryEmail(params: {
  readonly action: 'request_reset' | 'request_magic_link';
  readonly to: string;
  readonly token: string;
  readonly appUrl: string;
  readonly locale: 'es' | 'en';
  readonly tokenHash: string;
}): RecoveryEmail {
  const base = params.appUrl.replace(/\/+$/u, '');
  const isReset = params.action === 'request_reset';
  const link = `${base}/recover?mode=${isReset ? 'reset' : 'magic'}&email=${encodeURIComponent(params.to)}#token=${params.token}`;
  const es = params.locale === 'es';
  return {
    to: params.to,
    idempotencyKey: `recovery-${params.tokenHash.slice(0, 32)}`,
    subject: isReset
      ? es
        ? 'Restablece tu contraseña de BARBETHEUS'
        : 'Reset your BARBETHEUS password'
      : es
        ? 'Tu enlace de acceso a BARBETHEUS'
        : 'Your BARBETHEUS sign-in link',
    textBody: es
      ? `Usa este enlace (válido 30 minutos, un solo uso):\n${link}\n\nSi no lo solicitaste, ignora este mensaje.`
      : `Use this link (valid for 30 minutes, single use):\n${link}\n\nIf you did not request it, ignore this message.`,
  };
}

/**
 * Password reset / magic-link flow.
 * - Requests never reveal whether the e-mail exists (identical body, throttled by input).
 * - The token is delivered by e-mail via the deferred `deliver` callback, never in the response
 *   (a `devToken` is exposed ONLY in local/test environments).
 * - Confirming a reset revokes EVERY active session of the user and invalidates other tokens.
 */
export async function processRecoveryAction(
  pool: Pool,
  input: z.infer<typeof recoveryRequestSchema>,
  context: RecoveryContext = { appUrl: 'http://localhost:3000' },
): Promise<RecoveryResult> {
  const emailLower = input.email.trim().toLowerCase();
  const emailKey = throttleKey('recovery:email', emailLower);
  const ipKey = context.clientIp ? throttleKey('recovery:ip', context.clientIp) : null;
  const keys = ipKey ? [emailKey, ipKey] : [emailKey];
  await assertNotThrottled(pool, keys);

  const lookup = await pool.query<{
    readonly tenant_id: string;
    readonly user_id: string;
  }>(`SELECT tenant_id, user_id FROM iam.resolve_staff_login_by_email($1) WHERE active`, [
    emailLower,
  ]);
  const staff = lookup.rows[0];

  if (input.action === 'request_reset' || input.action === 'request_magic_link') {
    // Every request (known or unknown e-mail) consumes budget: caps mail-bombing and probing.
    await registerThrottleFailure(pool, emailKey, RECOVERY_POLICY);
    if (ipKey) await registerThrottleFailure(pool, ipKey, RECOVERY_POLICY);

    const tokenType = input.action === 'request_reset' ? 'password_reset' : 'magic_link';
    const { token, tokenHash } = generateActionToken(); // generated even for unknown e-mails
    if (!staff) {
      return { kind: 'accepted', body: { accepted: true }, deliver: null };
    }
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();

    await withTenantTransaction(
      pool,
      { tenantId: staff.tenant_id as TenantId, userId: staff.user_id as UserId },
      async (client) => {
        // Only the newest token of each type stays valid.
        await client.query(
          `UPDATE iam.auth_action_tokens SET consumed_at = now()
           WHERE user_id = $1 AND token_type = $2 AND consumed_at IS NULL`,
          [staff.user_id, tokenType],
        );
        await client.query(
          `INSERT INTO iam.auth_action_tokens (tenant_id, user_id, email, token_type, token_hash, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [staff.tenant_id, staff.user_id, emailLower, tokenType, tokenHash, expiresAt],
        );
      },
    );

    const email = buildRecoveryEmail({
      action: input.action,
      to: emailLower,
      token,
      appUrl: context.appUrl,
      locale: context.locale ?? 'es',
      tokenHash,
    });
    const exposeToken = process.env.NODE_ENV === 'test' || process.env.APP_ENV === 'local';
    return {
      kind: 'accepted',
      body: { accepted: true, ...(exposeToken ? { devToken: token } : {}) },
      deliver: async (send) => send(email),
    };
  }

  // --- Confirmation paths (token + email) ---------------------------------------------------
  const invalid = async (): Promise<never> => {
    await registerThrottleFailure(pool, emailKey, RECOVERY_POLICY);
    if (ipKey) await registerThrottleFailure(pool, ipKey, RECOVERY_POLICY);
    throw new AppError('UNAUTHORIZED', { details: [{ issue: 'Invalid or expired token.' }] });
  };
  if (!staff) {
    return invalid();
  }
  const tokenHash = hashSecretToken(input.token);
  const tenantCtx = { tenantId: staff.tenant_id as TenantId, userId: staff.user_id as UserId };

  if (input.action === 'confirm_reset') {
    const newHash = hashStaffPassword(input.newPassword);
    const done = await withTenantTransaction(pool, tenantCtx, async (client) => {
      const credential = await client.query(
        'SELECT user_id FROM iam.staff_credentials WHERE user_id = $1 AND active FOR UPDATE',
        [staff.user_id],
      );
      if (credential.rowCount !== 1) return false;
      const consumed = await client.query<{ readonly id: string }>(
        `UPDATE iam.auth_action_tokens
         SET consumed_at = now()
         WHERE token_hash = $1
           AND token_type = 'password_reset'
           AND user_id = $2
           AND consumed_at IS NULL
           AND expires_at > now()
         RETURNING id`,
        [tokenHash, staff.user_id],
      );
      if (consumed.rows.length === 0) return false;
      await client.query(`UPDATE iam.staff_credentials SET password_hash = $1 WHERE user_id = $2`, [
        newHash,
        staff.user_id,
      ]);
      // Credential change => every existing session (possibly an attacker's) dies.
      await client.query(
        `UPDATE iam.auth_sessions SET revoked_at = now()
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [staff.user_id],
      );
      await client.query(
        `UPDATE iam.auth_action_tokens SET consumed_at = now()
         WHERE user_id = $1 AND consumed_at IS NULL`,
        [staff.user_id],
      );
      return true;
    });
    if (!done) return invalid();
    await resetThrottle(pool, emailKey);
    // Lifting the e-mail lock also clears any brute-force lock on the account's login.
    await resetThrottle(pool, throttleKey('login:email', emailLower));
    return { kind: 'password_updated', body: { passwordUpdated: true } };
  }

  // confirm_magic_link: single-use sign-in. Accounts with an authenticator must also supply a code.
  const totpCode = input.totpCode;
  const outcome = await withTenantTransaction(pool, tenantCtx, async (client) => {
    const credential = await client.query(
      'SELECT user_id FROM iam.staff_credentials WHERE user_id = $1 AND active FOR UPDATE',
      [staff.user_id],
    );
    if (credential.rowCount !== 1) return 'invalid' as const;
    const enrolled = await userHasVerifiedTotp(client, staff.user_id);
    if (enrolled && !totpCode) return 'totp_required' as const;
    const peek = await client.query<{ readonly id: string }>(
      `SELECT id FROM iam.auth_action_tokens
       WHERE token_hash = $1 AND token_type = 'magic_link' AND user_id = $2
         AND consumed_at IS NULL AND expires_at > now()
       FOR UPDATE`,
      [tokenHash, staff.user_id],
    );
    if (peek.rows.length === 0) return 'invalid' as const;
    if (enrolled && totpCode && !(await verifyUserTotp(client, staff.user_id, totpCode))) {
      return 'invalid' as const;
    }
    await client.query(`UPDATE iam.auth_action_tokens SET consumed_at = now() WHERE id = $1`, [
      peek.rows[0]!.id,
    ]);
    return enrolled ? ('ok_mfa' as const) : ('ok' as const);
  });
  if (outcome === 'totp_required') {
    throw new AppError('MFA_REQUIRED', {
      details: [{ field: 'totpCode', issue: 'A 6-digit authenticator code is required.' }],
    });
  }
  if (outcome === 'invalid') return invalid();

  await resetThrottle(pool, emailKey);
  const sessionToken = await issueStaffSession(pool, {
    tenantId: staff.tenant_id,
    userId: staff.user_id,
    mfaVerified: outcome === 'ok_mfa',
    reauthenticated: false,
  });
  return {
    kind: 'session',
    body: {
      sessionToken,
      tenantId: staff.tenant_id,
      userId: staff.user_id,
      mfaVerified: outcome === 'ok_mfa',
    },
  };
}

export async function listTenantApiKeys(pool: Pool, actor: VerifiedActorContext) {
  assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        readonly id: string;
        readonly name: string;
        readonly key_prefix: string;
        readonly scopes: readonly string[];
        readonly revoked_at: Date | null;
        readonly created_at: Date;
      }>(
        `SELECT id, name, key_prefix, scopes, revoked_at, created_at
         FROM iam.tenant_api_keys
         ORDER BY created_at DESC`,
      );
      return res.rows.map((r) => ({
        id: r.id,
        name: r.name,
        keyPrefix: r.key_prefix,
        scopes: r.scopes,
        active: !r.revoked_at,
        createdAt: r.created_at.toISOString(),
      }));
    },
  );
}

export async function processApiKeyAction(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof apiKeyActionSchema>,
) {
  assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      if (input.action === 'create') {
        // A key can never carry a permission its creator does not hold.
        const excess = input.scopes.filter((scope) => !actor.permissions.has(scope));
        if (excess.length > 0) {
          throw new AppError('FORBIDDEN', {
            details: [
              { field: 'scopes', issue: `Scopes exceed your permissions: ${excess.join(', ')}` },
            ],
          });
        }
        const { plaintextKey, keyPrefix, keyHash } = generateScopedApiKey();
        const res = await client.query<{ readonly id: string }>(
          `INSERT INTO iam.tenant_api_keys (tenant_id, name, key_prefix, key_hash, scopes, created_by)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [actor.tenantId, input.name, keyPrefix, keyHash, input.scopes, actor.userId],
        );
        return {
          id: res.rows[0]!.id,
          name: input.name,
          keyPrefix,
          plaintextKey,
          scopes: input.scopes,
          active: true,
        };
      }

      const upd = await client.query<{ readonly id: string }>(
        `UPDATE iam.tenant_api_keys SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id`,
        [input.apiKeyId],
      );
      if (upd.rows.length === 0) {
        throw new AppError('NOT_FOUND', { details: [{ issue: 'API key not found.' }] });
      }
      return { id: input.apiKeyId, active: false };
    },
  );
}

export async function listOutboundWebhooks(pool: Pool, actor: VerifiedActorContext) {
  assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        readonly id: string;
        readonly name: string;
        readonly target_url: string;
        readonly events: readonly string[];
        readonly active: boolean;
        readonly created_at: Date;
      }>(
        `SELECT id, name, target_url, events, active, created_at
         FROM messaging.outbound_webhooks
         ORDER BY created_at DESC`,
      );
      return res.rows.map((r) => ({
        id: r.id,
        name: r.name,
        targetUrl: r.target_url,
        events: r.events,
        active: r.active,
        createdAt: r.created_at.toISOString(),
      }));
    },
  );
}

export async function createOutboundWebhook(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof outboundWebhookSchema>,
) {
  assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId });
  const safeUrl = validateWebhookEndpointUrl(input.targetUrl);
  const { token: signingSecret, tokenHash: signingSecretHash } = generateActionToken();
  const signingSecretEncrypted = encryptTotpSecret(signingSecret, getMfaEncryptionKey());

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{ readonly id: string }>(
        `INSERT INTO messaging.outbound_webhooks (
           tenant_id, name, target_url, events, signing_secret_hash, signing_secret_encrypted, active, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, true, $7)
         RETURNING id`,
        [
          actor.tenantId,
          input.name,
          safeUrl,
          input.events,
          signingSecretHash,
          signingSecretEncrypted,
          actor.userId,
        ],
      );
      return {
        id: res.rows[0]!.id,
        name: input.name,
        targetUrl: safeUrl,
        events: input.events,
        signingSecret,
        active: true,
      };
    },
  );
}
