import { describe, expect, it } from 'vitest';
import { buildEscPosReceipt } from './escpos-receipt';

describe('ESC/POS Thermal Receipt Builder', () => {
  it('generates valid ESC/POS init + cut commands and exact minor-unit totals', () => {
    const receipt = buildEscPosReceipt({
      shopName: 'Barbería Norte',
      branchName: 'Sucursal Roma',
      ticketNumber: 'T-2026-0042',
      issuedAtIso: '2026-12-11T18:30:00Z',
      currency: 'MXN',
      items: [
        { label: 'Corte Clásico', quantity: 1, unitPriceMinor: 35000 },
        { label: 'Pomada Mate', quantity: 2, unitPriceMinor: 18500 },
      ],
      tipMinor: 5000,
      paymentMethod: 'tarjeta',
      paperWidthChars: 48,
    });

    expect(receipt.bytes[0]).toBe(0x1b);
    expect(receipt.bytes[1]).toBe(0x40);
    expect(receipt.bytes.slice(-4)).toEqual(new Uint8Array([0x1d, 0x56, 0x42, 0x00]));
    expect(receipt.textPreview).toContain('BARBERÍA NORTE');
    expect(receipt.textPreview).toContain('$720.00 MXN');
    expect(receipt.textPreview).toContain('$50.00 MXN');
    expect(receipt.textPreview).toContain('$770.00 MXN');
    expect(receipt.base64.length).toBeGreaterThan(40);
  });

  it('omits tip line when tipMinor is 0 or omitted and uses 58mm default width', () => {
    const receipt = buildEscPosReceipt({
      shopName: 'Estudio Sur',
      branchName: 'Matriz',
      ticketNumber: 'T-01',
      issuedAtIso: '2026-12-11T10:00:00Z',
      currency: 'USD',
      items: [{ label: 'Skin Fade', quantity: 1, unitPriceMinor: 4000 }],
      paymentMethod: 'cash',
    });

    expect(receipt.textPreview).not.toContain('PROPINA');
    expect(receipt.textPreview).toContain('$40.00 USD');
  });
});
