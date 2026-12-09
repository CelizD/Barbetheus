import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import { SystemClock, type Clock } from '@/shared/kernel/time';
import { assertAuthorized, type VerifiedActorContext } from '../domain/rbac';

const MAX_SUPPORT_GRANT_MINUTES = 8 * 60;

export const issueSupportGrantSchema = z.object({
  supportUserId: z.string().uuid(),
  purpose: z.string().trim().min(10).max(500),
  durationMinutes: z.number().int().min(15).max(MAX_SUPPORT_GRANT_MINUTES),
});

export type IssueSupportGrantInput = z.infer<typeof issueSupportGrantSchema>;

/**
 * Issues a temporary, expiring, audited Volantius support access grant (SEC-009).
 */
export async function issueSupportGrant(
  pool: Pool,
  actor: VerifiedActorContext,
  input: IssueSupportGrantInput,
  meta: { readonly requestId: RequestId; readonly clientIp?: string | null },
  clock: Clock = new SystemClock(),
): Promise<{ readonly grantId: string; readonly expiresAt: string }> {
  assertAuthorized(actor, { action: 'tenant.manage', tenantId: actor.tenantId }, clock);

  if (input.supportUserId === actor.userId) {
    throw new AppError('RULE_VIOLATION', {
      details: [
        { field: 'supportUserId', issue: 'Approver cannot issue a support grant to self.' },
      ],
    });
  }

  const expiresAt = new Date(clock.now().getTime() + input.durationMinutes * 60_000).toISOString();

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO audit.access_grants (tenant_id, support_user_id, approved_by_user_id, purpose, expires_at)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [actor.tenantId, input.supportUserId, actor.userId, input.purpose, expiresAt],
      );

      const grantId = inserted.rows[0]?.id;
      if (!grantId) {
        throw new AppError('INTERNAL_ERROR');
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'iam.support_grant.issued',
        targetType: 'access_grant',
        targetId: grantId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          supportUserId: input.supportUserId,
          durationMinutes: input.durationMinutes,
          expiresAt,
        },
      });

      return { grantId, expiresAt };
    },
  );
}

export async function revokeSupportGrant(
  pool: Pool,
  actor: VerifiedActorContext,
  grantId: string,
  meta: { readonly requestId: RequestId; readonly clientIp?: string | null },
  clock: Clock = new SystemClock(),
): Promise<void> {
  assertAuthorized(actor, { action: 'tenant.manage', tenantId: actor.tenantId }, clock);

  await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const result = await client.query(
        `UPDATE audit.access_grants
         SET revoked_at = $1
         WHERE id = $2 AND revoked_at IS NULL`,
        [clock.now().toISOString(), grantId],
      );

      if ((result.rowCount ?? 0) === 0) {
        throw new AppError('NOT_FOUND');
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'iam.support_grant.revoked',
        targetType: 'access_grant',
        targetId: grantId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
      });
    },
  );
}
