export const TIP_PRESET_BPS = [0, 1_000, 1_500, 2_000] as const;
export type TipPresetBps = (typeof TIP_PRESET_BPS)[number];

export interface TipBreakdown {
  readonly serviceSubtotalMinor: number;
  readonly tipBps: number;
  readonly tipMinor: number;
  readonly grandTotalMinor: number;
}

/**
 * Exact integer minor-unit tip calculator (FIN-001: zero floating-point money math).
 * Tips are tracked separately from service revenue so barber payouts remain exact.
 */
export function calculateTipBreakdown(serviceSubtotalMinor: number, tipBps: number): TipBreakdown {
  if (!Number.isInteger(serviceSubtotalMinor) || serviceSubtotalMinor < 0) {
    throw new Error('serviceSubtotalMinor must be a non-negative integer');
  }
  if (!Number.isInteger(tipBps) || tipBps < 0 || tipBps > 5_000) {
    throw new Error('tipBps must be an integer between 0 and 5000 (0%–50%)');
  }

  const tipMinor = Math.round((serviceSubtotalMinor * tipBps) / 10_000);
  return {
    serviceSubtotalMinor,
    tipBps,
    tipMinor,
    grandTotalMinor: serviceSubtotalMinor + tipMinor,
  };
}
