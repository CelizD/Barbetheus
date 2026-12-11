import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { AppError } from '@/shared/http/errors';
import type { TenantId, UserId } from '@/shared/kernel/ids';
import { hashStaffPassword } from '../domain/password';
import {
  generateActionToken,
  generateScopedApiKey,
  hashSecretToken,
  validateWebhookEndpointUrl,
} from '../domain/security-tokens';
import { assertAuthorized, type VerifiedActorContext } from '../index';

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
    newPassword: z.string().min(6).max(128),
  }),
]);

export const apiKeyActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    name: z.string().trim().min(2).max(120),
    scopes: z.array(z.string().trim().min(2).max(60)).min(1).max(20).default(['booking.read']),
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
    .array(z.string().trim().min(3).max(80))
    .min(1)
    .max(20)
    .default(['appointment.created', 'sale.completed']),
});

export async function listActiveSessions(pool: Pool, actor: VerifiedActorContext) {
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

export async function processRecoveryAction(
  pool: Pool,
  input: z.infer<typeof recoveryRequestSchema>,
) {
  const emailLower = input.email.trim().toLowerCase();
  const lookup = await pool.query<{
    readonly tenant_id: string;
    readonly user_id: string;
  }>(`SELECT tenant_id, user_id FROM iam.resolve_staff_login_by_email($1)`, [emailLower]);
  const staff = lookup.rows[0];

  if (input.action === 'request_reset' || input.action === 'request_magic_link') {
    // Always return accepted=true without leaking whether email exists
    if (!staff) {
      return {
        accepted: true,
        tokenType: input.action === 'request_reset' ? 'password_reset' : 'magic_link',
      };
    }
    const { token, tokenHash } = generateActionToken();
    const tokenType = input.action === 'request_reset' ? 'password_reset' : 'magic_link';
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();

    await withTenantTransaction(
      pool,
      { tenantId: staff.tenant_id as TenantId, userId: staff.user_id as UserId },
      async (client) => {
        await client.query(
          `INSERT INTO iam.auth_action_tokens (tenant_id, user_id, email, token_type, token_hash, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [staff.tenant_id, staff.user_id, emailLower, tokenType, tokenHash, expiresAt],
        );
      },
    );

    return {
      accepted: true,
      tokenType,
      expiresAt,
      // Returned only for in-app/test verification; in production delivered via Resend/WhatsApp
      devToken: process.env.NODE_ENV === 'production' ? undefined : token,
    };
  }

  // Confirm password reset using one-time hashed token
  if (!staff) {
    throw new AppError('UNAUTHORIZED', { details: [{ issue: 'Invalid or expired reset token.' }] });
  }
  const tokenHash = hashSecretToken(input.token);
  const newHash = hashStaffPassword(input.newPassword);

  await withTenantTransaction(
    pool,
    { tenantId: staff.tenant_id as TenantId, userId: staff.user_id as UserId },
    async (client) => {
      const tokRes = await client.query<{ readonly id: string }>(
        `SELECT id FROM iam.auth_action_tokens
         WHERE token_hash = $1
           AND token_type = 'password_reset'
           AND lower(email) = $2
           AND consumed_at IS NULL
           AND expires_at > now()
         FOR UPDATE`,
        [tokenHash, emailLower],
      );
      if (tokRes.rows.length === 0) {
        throw new AppError('UNAUTHORIZED', {
          details: [{ issue: 'Invalid or expired reset token.' }],
        });
      }
      await client.query(`UPDATE iam.auth_action_tokens SET consumed_at = now() WHERE id = $1`, [
        tokRes.rows[0]!.id,
      ]);
      await client.query(`UPDATE iam.staff_credentials SET password_hash = $1 WHERE user_id = $2`, [
        newHash,
        staff.user_id,
      ]);
    },
  );

  return { passwordUpdated: true };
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

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{ readonly id: string }>(
        `INSERT INTO messaging.outbound_webhooks (
           tenant_id, name, target_url, events, signing_secret_hash, active, created_by
         )
         VALUES ($1, $2, $3, $4, $5, true, $6)
         RETURNING id`,
        [actor.tenantId, input.name, safeUrl, input.events, signingSecretHash, actor.userId],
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
