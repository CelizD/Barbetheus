import type { Pool } from 'pg';
import { z } from 'zod';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import type { RequestId, TenantId, UserId } from '@/shared/kernel/ids';
import { hashSessionToken } from '../domain/session';

export const logoutSchema = z
  .object({ scope: z.enum(['current', 'all']).default('current') })
  .default({ scope: 'current' });

export type LogoutInput = z.infer<typeof logoutSchema>;

/**
 * Revokes the session proven by the raw token (or all sessions of its user in that tenant).
 * Idempotent: an unknown, expired or already revoked token revokes nothing and reveals nothing.
 */
export async function revokeSessionByToken(
  pool: Pool,
  rawToken: string,
  input: LogoutInput,
  meta: { readonly requestId: RequestId; readonly clientIp?: string | null },
): Promise<{ readonly revokedCount: number }> {
  const row = await withUnscopedAppTransaction(pool, async (client) => {
    const res = await client.query<{ tenant_id: string; user_id: string; revoked_count: number }>(
      'SELECT * FROM iam.revoke_session($1, $2)',
      [hashSessionToken(rawToken), input.scope === 'all'],
    );
    return res.rows[0] ?? null;
  });
  if (!row) {
    return { revokedCount: 0 };
  }

  await withTenantTransaction(
    pool,
    { tenantId: row.tenant_id as TenantId, userId: row.user_id as UserId },
    async (client) => {
      await recordAuditEvent(client, {
        tenantId: row.tenant_id as TenantId,
        actorUserId: row.user_id as UserId,
        action: input.scope === 'all' ? 'iam.session.revoked_all' : 'iam.session.revoked',
        targetType: 'user',
        targetId: row.user_id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { revokedCount: row.revoked_count },
      });
    },
  );
  return { revokedCount: row.revoked_count };
}
