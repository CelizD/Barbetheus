import { describe, expect, it } from 'vitest';
import {
  computeRevenueBarHeights,
  estimateKioskWaitMinutes,
  findPeakHour,
  rankBranchesByRevenue,
} from './analytics-series';

describe('Wave 3 Analytics Charts, Multi-Branch Benchmark & Kiosk Wait Time', () => {
  it('computes normalized revenue bar heights including zero-revenue series', () => {
    const bars = computeRevenueBarHeights([
      { label: 'Lun', revenueMinor: 500_000, visits: 12 },
      { label: 'Mar', revenueMinor: 1_000_000, visits: 24 },
    ]);
    expect(bars[0]?.heightPercent).toBe(50);
    expect(bars[1]?.heightPercent).toBe(100);

    const zeroBars = computeRevenueBarHeights([{ label: 'Lun', revenueMinor: 0, visits: 0 }]);
    expect(zeroBars[0]?.heightPercent).toBe(8);
  });

  it('finds peak occupancy hour and handles empty list', () => {
    expect(findPeakHour([])).toBeNull();
    const peak = findPeakHour([
      { hourLabel: '10:00', occupancyPercent: 45 },
      { hourLabel: '17:00', occupancyPercent: 95 },
      { hourLabel: '19:00', occupancyPercent: 60 },
    ]);
    expect(peak?.hourLabel).toBe('17:00');
  });

  it('ranks branches by revenue descending and computes revenue share percent', () => {
    const ranked = rankBranchesByRevenue([
      {
        branchId: 'b2',
        branchName: 'Sucursal Condesa',
        revenueMinor: 300_000,
        visits: 10,
        occupancyPercent: 72,
        averageTicketMinor: 30_000,
      },
      {
        branchId: 'b1',
        branchName: 'Sucursal Roma Norte',
        revenueMinor: 700_000,
        visits: 20,
        occupancyPercent: 88,
        averageTicketMinor: 35_000,
      },
    ]);
    expect(ranked[0]?.branchName).toBe('Sucursal Roma Norte');
    expect(ranked[0]?.rank).toBe(1);
    expect(ranked[0]?.revenueSharePercent).toBe(70);
    expect(ranked[1]?.revenueSharePercent).toBe(30);
  });

  it('estimates kiosk walk-in wait time from queue ahead and active chairs', () => {
    expect(estimateKioskWaitMinutes(0, 3)).toBe(5);
    expect(estimateKioskWaitMinutes(3, 3)).toBe(25);
    expect(estimateKioskWaitMinutes(4, 2)).toBe(50);
  });
});
