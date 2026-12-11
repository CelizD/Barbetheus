import { AppError } from '@/shared/http/errors';

export interface WorkedDurationInput {
  readonly clockInIso: string;
  readonly clockOutIso: string;
  readonly breakMinutes?: number;
}

export interface WorkedDurationResult {
  readonly grossMinutes: number;
  readonly breakMinutes: number;
  readonly netWorkedMinutes: number;
  readonly formatted: string;
}

/**
 * Computes exact net worked minutes between clock-in and clock-out minus break minutes.
 */
export function calculateWorkedMinutes(input: WorkedDurationInput): WorkedDurationResult {
  const startMs = new Date(input.clockInIso).getTime();
  const endMs = new Date(input.clockOutIso).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'clockOutIso', issue: 'clockOutIso must be >= clockInIso.' }],
    });
  }
  const breakMin = Math.max(0, Math.trunc(input.breakMinutes ?? 0));
  const grossMinutes = Math.floor((endMs - startMs) / 60_000);
  const netWorkedMinutes = Math.max(0, grossMinutes - breakMin);
  const hours = Math.floor(netWorkedMinutes / 60);
  const mins = netWorkedMinutes % 60;
  return {
    grossMinutes,
    breakMinutes: breakMin,
    netWorkedMinutes,
    formatted: `${hours}h ${String(mins).padStart(2, '0')}m`,
  };
}

/**
 * Calculates inclusive calendar days for a vacation/leave request (YYYY-MM-DD).
 */
export function calculateLeaveDays(startDate: string, endDate: string): number {
  const start = new Date(`${startDate}T00:00:00.000Z`).getTime();
  const end = new Date(`${endDate}T00:00:00.000Z`).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'endDate', issue: 'endDate must be >= startDate.' }],
    });
  }
  return Math.floor((end - start) / 86_400_000) + 1;
}
