import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import type { VerifiedActorContext } from '@/modules/iam';
import type { RequestId } from '@/shared/kernel/ids';

export const registerPushSubscriptionSchema = z.object({
  endpoint: z.string().url().startsWith('https://'),
  p256dh: z.string().min(16).max(512),
  auth: z.string().min(8).max(256),
  userAgent: z.string().max(240).default(''),
});

export const unregisterPushSubscriptionSchema = z.object({
  endpoint: z.string().url().startsWith('https://'),
});

/**
 * Registers or reactivates a tenant-scoped Web Push subscription under RLS.
 */
export async function upsertPushSubscription(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof registerPushSubscriptionSchema>,
  meta: { readonly requestId: RequestId; readonly clientIp?: string | null },
): Promise<{ readonly id: string; readonly active: boolean }> {
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{ id: string; active: boolean }>(
        `INSERT INTO messaging.push_subscriptions (
           tenant_id, user_id, endpoint, p256dh, auth, user_agent, active
         )
         VALUES ($1, $2, $3, $4, $5, $6, true)
         ON CONFLICT (tenant_id, endpoint)
         DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
                       user_agent = EXCLUDED.user_agent, active = true
         RETURNING id, active`,
        [actor.tenantId, actor.userId, input.endpoint, input.p256dh, input.auth, input.userAgent],
      );
      const row = res.rows[0]!;
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'messaging.push_subscription.registered',
        targetType: 'push_subscription',
        targetId: row.id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {},
      });
      return row;
    },
  );
}

/**
 * Deactivates a Web Push subscription for the current tenant.
 */
export async function deactivatePushSubscription(
  pool: Pool,
  actor: VerifiedActorContext,
  endpoint: string,
): Promise<{ readonly deactivated: boolean }> {
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query(
        `UPDATE messaging.push_subscriptions
         SET active = false
         WHERE tenant_id = $1 AND user_id = $2 AND endpoint = $3`,
        [actor.tenantId, actor.userId, endpoint],
      );
      return { deactivated: (res.rowCount ?? 0) > 0 };
    },
  );
}
