export interface ServiceConsumableRecipe {
  readonly serviceName: string;
  readonly productSku: string;
  readonly quantityPerService: number;
  readonly unitLabel: string;
}

export interface ConsumableDeductionResult {
  readonly productSku: string;
  readonly deductedQuantity: number;
  readonly unitLabel: string;
  readonly remainingStock: number;
  readonly lowStockWarning: boolean;
}

/**
 * Calculates exact integer supply deductions when a service is completed.
 */
export function computeConsumableDeductions(
  recipes: readonly ServiceConsumableRecipe[],
  completedServiceName: string,
  currentStockBySku: Readonly<Record<string, number>>,
  lowStockThreshold = 10,
): readonly ConsumableDeductionResult[] {
  const target = completedServiceName.trim().toLowerCase();
  return recipes
    .filter((r) => r.serviceName.trim().toLowerCase() === target)
    .map((r) => {
      const current = Math.max(0, Math.trunc(currentStockBySku[r.productSku] ?? 0));
      const deduct = Math.max(1, Math.trunc(r.quantityPerService));
      const remainingStock = Math.max(0, current - deduct);
      return {
        productSku: r.productSku,
        deductedQuantity: deduct,
        unitLabel: r.unitLabel,
        remainingStock,
        lowStockWarning: remainingStock <= lowStockThreshold,
      };
    });
}
