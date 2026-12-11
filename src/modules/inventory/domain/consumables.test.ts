import { describe, expect, it } from 'vitest';
import { computeConsumableDeductions } from './consumables';

describe('Service Consumable Auto-Deductions (Wave 5)', () => {
  it('computes exact integer deductions and flags low stock warnings', () => {
    const deductions = computeConsumableDeductions(
      [
        {
          serviceName: 'Corte Clásico + Navaja',
          productSku: 'SKU-NAVAJA',
          quantityPerService: 1,
          unitLabel: 'pza',
        },
        {
          serviceName: 'Corte Clásico + Navaja',
          productSku: 'SKU-LOCION',
          quantityPerService: 15,
          unitLabel: 'ml',
        },
        {
          serviceName: 'Barba',
          productSku: 'SKU-ACEITE',
          quantityPerService: 5,
          unitLabel: 'ml',
        },
      ],
      'Corte Clásico + Navaja',
      { 'SKU-NAVAJA': 50, 'SKU-LOCION': 20 },
      10,
    );

    expect(deductions).toHaveLength(2);
    expect(deductions[0]).toEqual({
      productSku: 'SKU-NAVAJA',
      deductedQuantity: 1,
      unitLabel: 'pza',
      remainingStock: 49,
      lowStockWarning: false,
    });
    expect(deductions[1]).toEqual({
      productSku: 'SKU-LOCION',
      deductedQuantity: 15,
      unitLabel: 'ml',
      remainingStock: 5,
      lowStockWarning: true,
    });
  });
});
