export const STOCK_MOVEMENT_TYPES = [
  'receipt',
  'sale_consumption',
  'adjustment',
  'transfer_out',
  'transfer_in',
  'refund_restock',
] as const;

export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];
