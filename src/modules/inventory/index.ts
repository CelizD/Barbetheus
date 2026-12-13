export const STOCK_MOVEMENT_TYPES = [
  'receipt',
  'sale_consumption',
  'adjustment',
  'transfer_out',
  'transfer_in',
  'refund_restock',
] as const;

export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export {
  getStockLevels,
  initiateTransfer,
  initiateTransferSchema,
  receiveTransfer,
  recordMovementSchema,
  recordStockMovement,
  type InitiateTransferInput,
  type InventoryAuditMeta,
  type RecordMovementInput,
  type StockLevelView,
} from './application/inventory-service';
export { createInventorySetup, inventorySetupSchema } from './application/inventory-setup';
