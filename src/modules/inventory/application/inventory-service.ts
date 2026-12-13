import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { parseBranchId, type RequestId } from '@/shared/kernel/ids';

export const recordMovementSchema = z.object({
  locationId: z.string().uuid(),
  stockItemId: z.string().uuid(),
  movementType: z.enum(['receipt', 'sale_consumption', 'adjustment', 'refund_restock']),
  quantityDelta: z
    .number()
    .int()
    .refine((v) => v !== 0, 'quantityDelta must be non-zero.'),
  reason: z.string().trim().min(2).max(240),
  referenceType: z.string().trim().max(40).optional(),
  referenceId: z.string().trim().max(80).optional(),
});

export const initiateTransferSchema = z
  .object({
    fromLocationId: z.string().uuid(),
    toLocationId: z.string().uuid(),
    stockItemId: z.string().uuid(),
    quantity: z.number().int().positive(),
    reason: z.string().trim().min(2).max(240),
  })
  .refine((d) => d.fromLocationId !== d.toLocationId, {
    message: 'Transfer source and destination locations must differ.',
    path: ['toLocationId'],
  });

export type RecordMovementInput = z.infer<typeof recordMovementSchema>;
export type InitiateTransferInput = z.infer<typeof initiateTransferSchema>;

export interface InventoryAuditMeta {
  readonly requestId: RequestId;
  readonly idempotencyKey?: string;
  readonly clientIp?: string | null;
}

export interface StockLevelView {
  readonly stockItemId: string;
  readonly sku: string;
  readonly name: string;
  readonly itemKind: 'retail_product' | 'consumable';
  readonly onHandQuantity: number;
  readonly inTransitIncoming: number;
  readonly reorderPoint: number;
  readonly lowStockAlert: boolean;
  readonly negativeStock: boolean;
}

/**
 * Derives live stock levels strictly from SUM(quantity_delta) of immutable movements (BR-050, BR-052, BR-053).
 */
export async function getStockLevels(
  pool: Pool,
  actor: VerifiedActorContext,
  locationId: string,
): Promise<readonly StockLevelView[]> {
  assertAuthorized(actor, { action: 'inventory.read', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const location = await client.query<{ branch_id: string }>(
        "SELECT branch_id FROM inventory.locations WHERE id=$1 AND status='active'",
        [locationId],
      );
      if (!location.rows[0]) throw new AppError('NOT_FOUND');
      assertAuthorized(actor, {
        action: 'inventory.read',
        tenantId: actor.tenantId,
        branchId: parseBranchId(location.rows[0].branch_id),
      });
      const res = await client.query<{
        stock_item_id: string;
        sku: string;
        name: string;
        item_kind: 'retail_product' | 'consumable';
        reorder_point: number;
        on_hand: string;
        in_transit_in: string;
      }>(
        `SELECT
           si.id AS stock_item_id,
           si.sku,
           si.name,
           si.item_kind,
           si.reorder_point,
           COALESCE((
             SELECT SUM(sm.quantity_delta)
             FROM inventory.stock_movements sm
             WHERE sm.tenant_id = si.tenant_id
               AND sm.location_id = $1
               AND sm.stock_item_id = si.id
           ), 0)::text AS on_hand,
           COALESCE((
             SELECT SUM(tr.quantity)
             FROM inventory.transfers tr
             WHERE tr.tenant_id = si.tenant_id
               AND tr.to_location_id = $1
               AND tr.stock_item_id = si.id
               AND tr.status = 'in_transit'
           ), 0)::text AS in_transit_in
         FROM inventory.stock_items si
         WHERE si.active = true
         ORDER BY si.sku ASC`,
        [locationId],
      );

      return res.rows.map((r) => {
        const onHand = Number(r.on_hand);
        return {
          stockItemId: r.stock_item_id,
          sku: r.sku,
          name: r.name,
          itemKind: r.item_kind,
          onHandQuantity: onHand,
          inTransitIncoming: Number(r.in_transit_in),
          reorderPoint: r.reorder_point,
          lowStockAlert: onHand <= r.reorder_point,
          negativeStock: onHand < 0,
        };
      });
    },
  );
}

/**
 * Records an immutable stock movement idempotently and enforces negative stock policy (BR-050..BR-052).
 */
export async function recordStockMovement(
  pool: Pool,
  actor: VerifiedActorContext,
  input: RecordMovementInput,
  meta: InventoryAuditMeta,
): Promise<{
  readonly movementId: string;
  readonly onHandQuantity: number;
  readonly lowStockAlert: boolean;
  readonly negativeStockWarning: boolean;
  readonly replayed: boolean;
}> {
  assertAuthorized(actor, { action: 'inventory.write', tenantId: actor.tenantId });

  if (!meta.idempotencyKey || meta.idempotencyKey.length < 8) {
    throw new AppError('VALIDATION_ERROR', {
      details: [
        { field: 'Idempotency-Key', issue: 'Header Idempotency-Key (8-128 chars) is required.' },
      ],
    });
  }

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      // Lock location to serialize stock balance derivation
      const locRes = await client.query<{ allow_negative_stock: boolean; branch_id: string }>(
        `SELECT allow_negative_stock, branch_id FROM inventory.locations WHERE id = $1 AND status='active' FOR UPDATE`,
        [input.locationId],
      );
      const loc = locRes.rows[0];
      if (!loc) throw new AppError('NOT_FOUND');
      assertAuthorized(actor, {
        action: 'inventory.write',
        tenantId: actor.tenantId,
        branchId: parseBranchId(loc.branch_id),
      });

      const itemRes = await client.query<{ reorder_point: number }>(
        `SELECT reorder_point FROM inventory.stock_items WHERE id = $1`,
        [input.stockItemId],
      );
      const item = itemRes.rows[0];
      if (!item) throw new AppError('NOT_FOUND');

      const existing = await client.query<{ id: string }>(
        `SELECT id FROM inventory.stock_movements WHERE idempotency_key = $1`,
        [meta.idempotencyKey],
      );

      const balRes = await client.query<{ bal: string }>(
        `SELECT COALESCE(SUM(quantity_delta), 0)::text AS bal
         FROM inventory.stock_movements
         WHERE location_id = $1 AND stock_item_id = $2`,
        [input.locationId, input.stockItemId],
      );
      const currentBalance = Number(balRes.rows[0]?.bal ?? '0');

      if (existing.rows[0]) {
        return {
          movementId: existing.rows[0].id,
          onHandQuantity: currentBalance,
          lowStockAlert: currentBalance <= item.reorder_point,
          negativeStockWarning: currentBalance < 0,
          replayed: true,
        };
      }

      const nextBalance = currentBalance + input.quantityDelta;
      if (nextBalance < 0 && !loc.allow_negative_stock) {
        throw new AppError('RULE_VIOLATION', {
          details: [
            {
              field: 'quantityDelta',
              issue: 'Insufficient stock; negative stock is blocked for this location (BR-052).',
            },
          ],
        });
      }

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO inventory.stock_movements (
           tenant_id, location_id, stock_item_id, movement_type, quantity_delta,
           reason, reference_type, reference_id, idempotency_key, created_by_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id`,
        [
          actor.tenantId,
          input.locationId,
          input.stockItemId,
          input.movementType,
          input.quantityDelta,
          input.reason,
          input.referenceType ?? null,
          input.referenceId ?? null,
          meta.idempotencyKey,
          actor.userId,
        ],
      );
      const movementId = inserted.rows[0]?.id;
      if (!movementId) throw new AppError('INTERNAL_ERROR');

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'inventory.movement.recorded',
        targetType: 'stock_item',
        targetId: input.stockItemId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          locationId: input.locationId,
          movementType: input.movementType,
          quantityDelta: input.quantityDelta,
          onHandQuantity: nextBalance,
        },
      });

      return {
        movementId,
        onHandQuantity: nextBalance,
        lowStockAlert: nextBalance <= item.reorder_point,
        negativeStockWarning: nextBalance < 0,
        replayed: false,
      };
    },
  );
}

/**
 * Initiates a two-phase transfer: deducts origin (`transfer_out`), marks `in_transit`;
 * destination stock does NOT increase until `receiveTransfer` is executed (BR-053).
 */
export async function initiateTransfer(
  pool: Pool,
  actor: VerifiedActorContext,
  input: InitiateTransferInput,
  meta: InventoryAuditMeta,
): Promise<{
  readonly transferId: string;
  readonly status: 'in_transit';
  readonly outMovementId: string;
}> {
  assertAuthorized(actor, { action: 'inventory.write', tenantId: actor.tenantId });

  if (!meta.idempotencyKey || meta.idempotencyKey.length < 8) {
    throw new AppError('VALIDATION_ERROR', {
      details: [
        { field: 'Idempotency-Key', issue: 'Header Idempotency-Key (8-128 chars) is required.' },
      ],
    });
  }

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const locRes = await client.query<{ allow_negative_stock: boolean; branch_id: string }>(
        `SELECT allow_negative_stock, branch_id FROM inventory.locations WHERE id = $1 AND status='active' FOR UPDATE`,
        [input.fromLocationId],
      );
      const loc = locRes.rows[0];
      if (!loc) throw new AppError('NOT_FOUND');
      assertAuthorized(actor, {
        action: 'inventory.write',
        tenantId: actor.tenantId,
        branchId: parseBranchId(loc.branch_id),
      });

      const balRes = await client.query<{ bal: string }>(
        `SELECT COALESCE(SUM(quantity_delta), 0)::text AS bal
         FROM inventory.stock_movements
         WHERE location_id = $1 AND stock_item_id = $2`,
        [input.fromLocationId, input.stockItemId],
      );
      const currentBalance = Number(balRes.rows[0]?.bal ?? '0');
      if (currentBalance - input.quantity < 0 && !loc.allow_negative_stock) {
        throw new AppError('RULE_VIOLATION', {
          details: [
            {
              field: 'quantity',
              issue: 'Insufficient stock at source location for transfer (BR-052).',
            },
          ],
        });
      }

      const outMov = await client.query<{ id: string }>(
        `INSERT INTO inventory.stock_movements (
           tenant_id, location_id, stock_item_id, movement_type, quantity_delta,
           reason, reference_type, idempotency_key, created_by_user_id
         )
         VALUES ($1, $2, $3, 'transfer_out', $4, $5, 'transfer', $6, $7)
         RETURNING id`,
        [
          actor.tenantId,
          input.fromLocationId,
          input.stockItemId,
          -input.quantity,
          input.reason,
          `tout-${meta.idempotencyKey}`,
          actor.userId,
        ],
      );
      const outMovementId = outMov.rows[0]?.id;
      if (!outMovementId) throw new AppError('INTERNAL_ERROR');

      const trRes = await client.query<{ id: string }>(
        `INSERT INTO inventory.transfers (
           tenant_id, from_location_id, to_location_id, stock_item_id, quantity,
           status, out_movement_id, created_by_user_id
         )
         VALUES ($1, $2, $3, $4, $5, 'in_transit', $6, $7)
         RETURNING id`,
        [
          actor.tenantId,
          input.fromLocationId,
          input.toLocationId,
          input.stockItemId,
          input.quantity,
          outMovementId,
          actor.userId,
        ],
      );
      const transferId = trRes.rows[0]?.id;
      if (!transferId) throw new AppError('INTERNAL_ERROR');

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'inventory.transfer.initiated',
        targetType: 'transfer',
        targetId: transferId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          fromLocationId: input.fromLocationId,
          toLocationId: input.toLocationId,
          quantity: input.quantity,
        },
      });

      return { transferId, status: 'in_transit' as const, outMovementId };
    },
  );
}

/**
 * Completes an in-transit transfer by posting the linked `transfer_in` at destination (BR-053).
 */
export async function receiveTransfer(
  pool: Pool,
  actor: VerifiedActorContext,
  transferId: string,
  meta: InventoryAuditMeta,
): Promise<{
  readonly transferId: string;
  readonly status: 'received';
  readonly inMovementId: string;
}> {
  assertAuthorized(actor, { action: 'inventory.write', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const trRes = await client.query<{
        id: string;
        to_location_id: string;
        stock_item_id: string;
        quantity: number;
        status: string;
      }>(
        `SELECT id, to_location_id, stock_item_id, quantity, status
         FROM inventory.transfers
         WHERE id = $1
         FOR UPDATE`,
        [transferId],
      );

      const tr = trRes.rows[0];
      if (!tr) throw new AppError('NOT_FOUND');
      const destination = await client.query<{ branch_id: string }>(
        "SELECT branch_id FROM inventory.locations WHERE id=$1 AND status='active' FOR UPDATE",
        [tr.to_location_id],
      );
      if (!destination.rows[0]) throw new AppError('NOT_FOUND');
      assertAuthorized(actor, {
        action: 'inventory.write',
        tenantId: actor.tenantId,
        branchId: parseBranchId(destination.rows[0].branch_id),
      });
      if (tr.status !== 'in_transit') {
        throw new AppError('CONFLICT', {
          details: [{ field: 'status', issue: 'Transfer is no longer in transit.' }],
        });
      }

      const inMov = await client.query<{ id: string }>(
        `INSERT INTO inventory.stock_movements (
           tenant_id, location_id, stock_item_id, movement_type, quantity_delta,
           reason, reference_type, reference_id, idempotency_key, created_by_user_id
         )
         VALUES ($1, $2, $3, 'transfer_in', $4, 'Recepción de transferencia', 'transfer', $5, $6, $7)
         RETURNING id`,
        [
          actor.tenantId,
          tr.to_location_id,
          tr.stock_item_id,
          tr.quantity,
          transferId,
          `tin-${transferId}`,
          actor.userId,
        ],
      );
      const inMovementId = inMov.rows[0]?.id;
      if (!inMovementId) throw new AppError('INTERNAL_ERROR');

      await client.query(
        `UPDATE inventory.transfers
         SET status = 'received', in_movement_id = $2, received_by_user_id = $3, received_at = now()
         WHERE id = $1`,
        [transferId, inMovementId, actor.userId],
      );

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'inventory.transfer.received',
        targetType: 'transfer',
        targetId: transferId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { toLocationId: tr.to_location_id, quantity: tr.quantity },
      });

      return { transferId, status: 'received' as const, inMovementId };
    },
  );
}
