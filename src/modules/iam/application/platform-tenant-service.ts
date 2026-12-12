import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import type { VerifiedActorContext } from '../domain/rbac';
import { assertPlatformOperator } from '../domain/platform-operator';
import { issueOwnerInvitation, type OwnerInvitation } from './private-invitation';

export const platformTenantActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('invite'), tenantId: z.string().uuid() }).strict(),
  z
    .object({
      action: z.literal('set_access'),
      tenantId: z.string().uuid(),
      status: z.literal('suspended'),
    })
    .strict(),
  z
    .object({
      action: z.literal('activate'),
      tenantId: z.string().uuid(),
      validUntil: z.string().datetime({ offset: true }),
    })
    .strict(),
]);

type PlatformTenantAction = z.infer<typeof platformTenantActionSchema>;
type Meta = { readonly requestId: RequestId; readonly allowedUserIds: string | undefined };

async function lockManualTenant(client: PoolClient, tenantId: string) {
  const result = await client.query<{ status: string; manual_valid_until: Date }>(
    `SELECT t.status, s.manual_valid_until
     FROM iam.tenants t JOIN core.saas_subscriptions s ON s.tenant_id = t.id
     WHERE t.id = $1 AND t.deleted_at IS NULL AND t.status <> 'archived'
       AND s.manual_valid_until IS NOT NULL AND s.billing_provider IS NULL
     FOR UPDATE OF t, s`,
    [tenantId],
  );
  const tenant = result.rows[0];
  if (!tenant) throw new AppError('NOT_FOUND');
  return tenant;
}

export async function managePlatformTenant(
  pool: Pool,
  actor: VerifiedActorContext,
  input: PlatformTenantAction,
  meta: Meta,
): Promise<{ tenantId: string; status: string; invitation?: OwnerInvitation }> {
  assertPlatformOperator(actor, meta.allowedUserIds, true);
  // Never suspend or modify the operator's own platform trust context.
  if (input.tenantId === actor.tenantId) throw new AppError('FORBIDDEN');
  if (input.action === 'activate' && Date.parse(input.validUntil) <= Date.now()) {
    throw new AppError('VALIDATION_ERROR');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const tenant = await lockManualTenant(client, input.tenantId);
    let invitation: OwnerInvitation | undefined;
    let status = tenant.status;
    if (input.action === 'invite') {
      if (tenant.status !== 'active' || tenant.manual_valid_until.getTime() <= Date.now()) {
        throw new AppError('CONFLICT');
      }
      const owner = await client.query<{ user_id: string; email: string }>(
        `SELECT sc.user_id, sc.email FROM iam.staff_credentials sc
         JOIN iam.memberships m ON m.tenant_id = sc.tenant_id AND m.user_id = sc.user_id
         JOIN iam.roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id
         WHERE sc.tenant_id = $1 AND sc.active AND sc.role_code = 'owner'
           AND m.status = 'active' AND r.code = 'owner'
         FOR UPDATE OF sc`,
        [input.tenantId],
      );
      if (owner.rows.length !== 1) throw new AppError('CONFLICT');
      const row = owner.rows[0]!;
      invitation = await issueOwnerInvitation(client, input.tenantId, row.user_id, row.email);
    } else {
      status = input.action === 'activate' ? 'active' : 'suspended';
      // Revoke on either transition: suspended credentials never regain a prior session.
      await client.query(
        'UPDATE iam.auth_sessions SET revoked_at = now() WHERE tenant_id = $1 AND revoked_at IS NULL',
        [input.tenantId],
      );
      await client.query(
        'UPDATE iam.auth_action_tokens SET consumed_at = now() WHERE tenant_id = $1 AND consumed_at IS NULL',
        [input.tenantId],
      );
      await client.query('UPDATE iam.tenants SET status = $2 WHERE id = $1', [
        input.tenantId,
        status,
      ]);
      if (input.action === 'activate') {
        await client.query(
          `UPDATE core.saas_subscriptions SET status = 'active', current_period_start = now(),
             current_period_end = $2, manual_valid_until = $2, suspended_reason = NULL
           WHERE tenant_id = $1`,
          [input.tenantId, input.validUntil],
        );
      } else {
        await client.query(
          `UPDATE core.saas_subscriptions SET status = 'suspended', suspended_reason = 'volantius_manual'
           WHERE tenant_id = $1`,
          [input.tenantId],
        );
      }
    }
    await client.query(
      `INSERT INTO audit.events (tenant_id, actor_user_id, action, target_type, target_id,
         outcome, request_id, metadata)
       VALUES ($1, $2, $3, 'tenant', $1::uuid::text, 'success', $4, $5::jsonb)`,
      [
        input.tenantId,
        actor.userId,
        `iam.tenant.${input.action}`,
        meta.requestId,
        JSON.stringify({ status }),
      ],
    );
    await client.query('COMMIT');
    return { tenantId: input.tenantId, status, ...(invitation ? { invitation } : {}) };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
