import { describe, expect, it } from 'vitest';
import { mvpReportQuerySchema, summarizeMvpReportSales, type MvpReportSale } from './mvp-reports';

const sale: MvpReportSale = {
  currency: 'MXN',
  totalMinor: '10001',
  tipMinor: '500',
  commissionMinor: '3333',
  method: 'cash',
  serviceId: 'cut',
  serviceName: 'Corte',
  resourceId: 'barber',
  barberName: 'Luis',
  valid: true,
};

describe('MVP-08 report periods and exact financial totals', () => {
  it('accepts a local day, ISO week or calendar month and rejects invalid dates and scope', () => {
    expect(mvpReportQuerySchema.parse({})).toEqual({ period: 'day' });
    expect(mvpReportQuerySchema.parse({ period: 'week', date: '2028-02-29' })).toEqual({
      period: 'week',
      date: '2028-02-29',
    });
    for (const date of ['2026-02-29', '1999-12-31', '2101-01-01', '2026-13-01', 'bad']) {
      expect(mvpReportQuerySchema.safeParse({ date }).success).toBe(false);
    }
    expect(mvpReportQuerySchema.safeParse({ period: 'year' }).success).toBe(false);
    expect(mvpReportQuerySchema.safeParse({ branchId: 'other' }).success).toBe(false);
    expect(mvpReportQuerySchema.safeParse({ tenantId: 'other' }).success).toBe(false);
  });
  it('reconciles all groupings exactly without mixing currencies or repricing historical sales', () => {
    const data = summarizeMvpReportSales([
      sale,
      { ...sale, method: 'card_tokenized', tipMinor: '100', commissionMinor: '5001' },
      {
        ...sale,
        method: 'transfer',
        serviceId: 'beard',
        serviceName: 'Barba',
        resourceId: 'barber2',
        barberName: 'Ana',
        tipMinor: '0',
        commissionMinor: '2500',
      },
      { ...sale, currency: 'USD', totalMinor: '9007199254740993', commissionMinor: '0' },
    ]);
    expect(data.map((item) => item.currency)).toEqual(['MXN', 'USD']);
    expect(data[0]).toMatchObject({
      salesCount: 3,
      serviceMinor: '30003',
      tipMinor: '600',
      commissionMinor: '10834',
      collectedMinor: '30603',
    });
    expect(data[0]?.services.map((row) => row.id)).toEqual(['cut', 'beard']);
    expect(data[0]?.barbers[0]).toMatchObject({ id: 'barber', commissionMinor: '8334' });
    expect(data[0]?.methods).toHaveLength(3);
    expect(data[1]?.collectedMinor).toBe('9007199254741493');
    for (const group of data) {
      for (const rows of [group.methods, group.services, group.barbers]) {
        expect(rows.reduce((sum, row) => sum + BigInt(row.collectedMinor), 0n).toString()).toBe(
          group.collectedMinor,
        );
        expect(rows.reduce((sum, row) => sum + BigInt(row.commissionMinor), 0n).toString()).toBe(
          group.commissionMinor,
        );
      }
    }
  });
  it('fails closed on inconsistent records or excessive volume and supports empty periods', () => {
    expect(summarizeMvpReportSales([])).toEqual([]);
    expect(() => summarizeMvpReportSales([sale, { ...sale, valid: false }])).toThrow(
      'RULE_VIOLATION',
    );
    expect(() => summarizeMvpReportSales(Array.from({ length: 10001 }, () => sale))).toThrow(
      'RULE_VIOLATION',
    );
  });
});
