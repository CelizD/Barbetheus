export interface DailyRevenuePoint {
  readonly label: string;
  readonly revenueMinor: number;
  readonly visits: number;
}

export interface HourlyOccupancyPoint {
  readonly hourLabel: string;
  readonly occupancyPercent: number;
}

export interface BranchComparisonRow {
  readonly branchId: string;
  readonly branchName: string;
  readonly revenueMinor: number;
  readonly visits: number;
  readonly occupancyPercent: number;
  readonly averageTicketMinor: number;
}

/**
 * Scales daily revenue points into percentage bar heights (0..100) using integer minor units.
 */
export function computeRevenueBarHeights(
  points: readonly DailyRevenuePoint[],
): readonly (DailyRevenuePoint & { readonly heightPercent: number })[] {
  const maxMinor = points.reduce((max, p) => (p.revenueMinor > max ? p.revenueMinor : max), 0);
  return points.map((p) => ({
    ...p,
    heightPercent: maxMinor > 0 ? Math.max(8, Math.round((p.revenueMinor * 100) / maxMinor)) : 8,
  }));
}

/**
 * Finds the peak occupancy hour from an hourly distribution.
 */
export function findPeakHour(points: readonly HourlyOccupancyPoint[]): HourlyOccupancyPoint | null {
  if (points.length === 0) return null;
  let peak = points[0]!;
  for (const p of points) {
    if (p.occupancyPercent > peak.occupancyPercent) {
      peak = p;
    }
  }
  return peak;
}

/**
 * Sorts branches by revenue descending and computes each branch's share of total revenue (0..100%).
 */
export function rankBranchesByRevenue(
  branches: readonly BranchComparisonRow[],
): readonly (BranchComparisonRow & {
  readonly rank: number;
  readonly revenueSharePercent: number;
})[] {
  const totalMinor = branches.reduce((sum, b) => sum + b.revenueMinor, 0);
  const sorted = [...branches].sort((a, b) => b.revenueMinor - a.revenueMinor);
  return sorted.map((branch, idx) => ({
    ...branch,
    rank: idx + 1,
    revenueSharePercent: totalMinor > 0 ? Math.round((branch.revenueMinor * 100) / totalMinor) : 0,
  }));
}

/**
 * Estimates walk-in wait time in minutes based on queue length and active chairs.
 */
export function estimateKioskWaitMinutes(queueAhead: number, activeChairs: number): number {
  const safeQueue = Math.max(0, Math.trunc(queueAhead));
  const safeChairs = Math.max(1, Math.trunc(activeChairs));
  if (safeQueue === 0) return 5;
  return Math.ceil((safeQueue * 25) / safeChairs);
}
