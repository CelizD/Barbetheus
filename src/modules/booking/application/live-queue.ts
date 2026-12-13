import type { Pool } from 'pg';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import {
  assertAuthorized,
  assertInteractiveSession,
  type VerifiedActorContext,
} from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { parseBranchId } from '@/shared/kernel/ids';

export interface LiveQueueView {
  branchName: string;
  updatedAt: string;
  turns: readonly { folio: string; status: 'checked_in' | 'in_service'; startAt: string }[];
}

/** Authenticated waiting-room screen. No names, contact details or internal appointment IDs. */
export async function readLiveQueue(
  pool: Pool,
  actor: VerifiedActorContext,
  slug: string,
  branchId: string,
): Promise<LiveQueueView> {
  assertInteractiveSession(actor);
  if (!['owner', 'receptionist'].includes(actor.role) || actor.customRoleCode)
    throw new AppError('FORBIDDEN');
  assertAuthorized(actor, {
    action: 'booking.read',
    tenantId: actor.tenantId,
    branchId: parseBranchId(branchId),
  });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const info = await client.query<{ name: string }>(
        `SELECT b.name FROM core.branches b JOIN iam.tenants t ON t.id=b.tenant_id
       WHERE b.tenant_id=$1 AND b.id=$2 AND t.slug=$3 AND t.status='active'
       AND t.deleted_at IS NULL AND b.status='active' AND b.deleted_at IS NULL`,
        [actor.tenantId, branchId, slug],
      );
      if (!info.rows[0]) throw new AppError('NOT_FOUND');
      const result = await client.query<{
        folio: string;
        status: 'checked_in' | 'in_service';
        start_at: Date;
      }>(
        `SELECT upper(right(id::text,8)) AS folio, status, start_at
       FROM booking.appointments WHERE tenant_id=$1 AND branch_id=$2 AND status IN ('checked_in','in_service')
       ORDER BY start_at, id LIMIT 100`,
        [actor.tenantId, branchId],
      );
      return {
        branchName: info.rows[0].name,
        updatedAt: new Date().toISOString(),
        turns: result.rows.map((turn) => ({
          folio: turn.folio,
          status: turn.status,
          startAt: turn.start_at.toISOString(),
        })),
      };
    },
  );
}
