import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import {
  assertAuthorized,
  assertInteractiveSession,
  type VerifiedActorContext,
} from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { parseBranchId, type RequestId } from '@/shared/kernel/ids';
import { SUPPORTED_CURRENCIES } from '@/shared/kernel/money';
export const inventorySetupSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('location'),
    branchId: z.string().uuid(),
    code: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,39}$/),
    name: z.string().trim().min(2).max(120),
  }),
  z.object({
    kind: z.literal('item'),
    branchId: z.string().uuid(),
    sku: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{1,49}$/),
    name: z.string().trim().min(2).max(120),
    itemKind: z.enum(['retail_product', 'consumable']),
    reorderPoint: z.number().int().min(0),
    unitCostMinor: z.number().int().min(0),
    currency: z.enum(SUPPORTED_CURRENCIES),
  }),
]);
export async function createInventorySetup(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof inventorySetupSchema>,
  requestId: RequestId,
) {
  assertInteractiveSession(actor);
  if (!['owner', 'admin'].includes(actor.role)) throw new AppError('FORBIDDEN');
  assertAuthorized(actor, {
    action: 'inventory.write',
    tenantId: actor.tenantId,
    branchId: parseBranchId(input.branchId),
  });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const branch = await client.query<{ currency: string }>(
        "SELECT currency FROM core.branches WHERE tenant_id=$1 AND id=$2 AND status='active' AND deleted_at IS NULL",
        [actor.tenantId, input.branchId],
      );
      if (!branch.rows[0]) throw new AppError('NOT_FOUND');
      if (input.kind === 'item' && branch.rows[0].currency !== input.currency)
        throw new AppError('VALIDATION_ERROR');
      const row = (
        input.kind === 'location'
          ? await client.query<{ id: string }>(
              `INSERT INTO inventory.locations(tenant_id,branch_id,code,name) VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id,branch_id,code) DO NOTHING RETURNING id`,
              [actor.tenantId, input.branchId, input.code, input.name],
            )
          : await client.query<{ id: string }>(
              `INSERT INTO inventory.stock_items(tenant_id,sku,name,item_kind,reorder_point,unit_cost_minor,currency) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(tenant_id,sku) DO NOTHING RETURNING id`,
              [
                actor.tenantId,
                input.sku,
                input.name,
                input.itemKind,
                input.reorderPoint,
                input.unitCostMinor,
                input.currency,
              ],
            )
      ).rows[0];
      if (!row) throw new AppError('CONFLICT');
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: `inventory.${input.kind}.created`,
        targetType: `inventory_${input.kind}`,
        targetId: row.id,
        outcome: 'success',
        requestId,
        metadata: { branchId: input.branchId },
      });
      return { id: row.id };
    },
  );
}
