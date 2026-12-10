import { describe, expect, it } from 'vitest';
import { AppError } from '@/shared/http/errors';
import { buildCfdi40DraftXml, buildEscPosReceipt, formatMinorDecimal } from './receipts-and-fiscal';

describe('ESC/POS Thermal Receipts & CFDI 4.0 XML Domain', () => {
  it('formats integer minor units accurately without floating-point errors', () => {
    expect(formatMinorDecimal(35_000)).toBe('350.00');
    expect(formatMinorDecimal(105)).toBe('1.05');
    expect(formatMinorDecimal(-250)).toBe('-2.50');
  });

  it('generates 58mm (32-col) and 80mm (48-col) ESC/POS receipts with init and cut bytes', () => {
    const r58 = buildEscPosReceipt({
      businessName: 'Barbería Central',
      branchName: 'Roma Norte',
      saleId: '12345678-1111-2222-3333-444444444444',
      issuedAtIso: '2026-12-10T16:00:00.000Z',
      currency: 'MXN',
      widthMm: 58,
      lines: [
        {
          description: 'Corte Clásico + Barba Premium',
          quantity: 1,
          unitPriceMinor: 35_000,
          lineTotalMinor: 35_000,
        },
      ],
      subtotalMinor: 30_172,
      taxMinor: 4_828,
      totalMinor: 35_000,
    });

    expect(r58.columns).toBe(32);
    expect(r58.plainText).toContain('TOTAL');
    expect(r58.plainText).toContain('MXN 350.00');
    const raw = Buffer.from(r58.escPosBase64, 'base64');
    expect(raw[0]).toBe(0x1b);
    expect(raw[1]).toBe(0x40);
    expect(raw[raw.length - 3]).toBe(0x1d);
    expect(raw[raw.length - 2]).toBe(0x56);

    const r80 = buildEscPosReceipt({
      businessName: 'Barbería Central',
      branchName: 'Roma Norte',
      saleId: '12345678-1111-2222-3333-444444444444',
      issuedAtIso: '2026-12-10T16:00:00.000Z',
      currency: 'USD',
      widthMm: 80,
      lines: [
        { description: 'Classic Cut', quantity: 2, unitPriceMinor: 2_500, lineTotalMinor: 5_000 },
      ],
      subtotalMinor: 5_000,
      taxMinor: 0,
      totalMinor: 5_000,
    });
    expect(r80.columns).toBe(48);
    expect(r80.plainText).toContain('USD 50.00');
  });

  it('builds XML-escaped CFDI 4.0 draft and rejects malformed RFC/CP/regime', () => {
    const xml = buildCfdi40DraftXml({
      folio: 'SALE-001',
      issuedAtIso: '2026-12-10T16:00:00.000Z',
      currency: 'MXN',
      issuerRfc: 'BAR240101AB1',
      issuerName: 'BARBERIA & CO <S.A.>',
      issuerFiscalRegime: '601',
      expeditionPostalCode: '06700',
      recipientRfc: 'XAXX010101000',
      recipientName: 'PUBLICO EN GENERAL',
      recipientPostalCode: '06700',
      recipientFiscalRegime: '616',
      cfdiUse: 'S01',
      lines: [
        {
          description: 'Corte "Ejecutivo"',
          quantity: 1,
          unitPriceMinor: 30_172,
          lineTotalMinor: 30_172,
        },
      ],
      subtotalMinor: 30_172,
      taxMinor: 4_828,
      totalMinor: 35_000,
    });

    expect(xml).toContain('Version="4.0"');
    expect(xml).toContain('BARBERIA &amp; CO &lt;S.A.&gt;');
    expect(xml).toContain('Corte &quot;Ejecutivo&quot;');
    expect(xml).toContain('Total="350.00"');

    expect(() =>
      buildCfdi40DraftXml({
        folio: 'SALE-002',
        issuedAtIso: '2026-12-10T16:00:00.000Z',
        currency: 'MXN',
        issuerRfc: 'INVALID',
        issuerName: 'A',
        issuerFiscalRegime: '601',
        expeditionPostalCode: '06700',
        recipientRfc: 'XAXX010101000',
        recipientName: 'B',
        recipientPostalCode: '06700',
        recipientFiscalRegime: '616',
        cfdiUse: 'S01',
        lines: [{ description: 'Corte', quantity: 1, unitPriceMinor: 100, lineTotalMinor: 100 }],
        subtotalMinor: 100,
        taxMinor: 0,
        totalMinor: 100,
      }),
    ).toThrow(AppError);
  });
});
