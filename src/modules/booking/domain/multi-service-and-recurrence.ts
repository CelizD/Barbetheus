import { AppError } from '@/shared/http/errors';

export interface SelectableServiceItem {
  readonly id: string;
  readonly name: string;
  readonly durationMinutes: number;
  readonly priceMinor: number;
}

export interface MultiServiceSummary {
  readonly count: number;
  readonly totalDurationMinutes: number;
  readonly totalPriceMinor: number;
  readonly combinedLabel: string;
}

/**
 * Sums multiple selected services into exact integer minor-unit price and total duration.
 */
export function calculateMultiServiceTotals(
  services: readonly SelectableServiceItem[],
): MultiServiceSummary {
  let totalDurationMinutes = 0;
  let totalPriceMinor = 0;

  for (const srv of services) {
    if (!Number.isInteger(srv.priceMinor) || srv.priceMinor < 0) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'priceMinor', issue: 'Service price must be a non-negative integer.' }],
      });
    }
    totalDurationMinutes += Math.max(5, Math.trunc(srv.durationMinutes));
    totalPriceMinor += srv.priceMinor;
  }

  return {
    count: services.length,
    totalDurationMinutes,
    totalPriceMinor,
    combinedLabel: services.map((s) => s.name).join(' + '),
  };
}

export type RecurrenceFrequency = 'none' | 'weekly' | 'biweekly' | 'monthly';

export interface RecurrenceInput {
  readonly startIso: string;
  readonly frequency: RecurrenceFrequency;
  readonly count: number;
}

/**
 * Generates deterministic UTC ISO timestamps for recurring appointments.
 */
export function generateRecurrenceOccurrences(input: RecurrenceInput): readonly string[] {
  const startDate = new Date(input.startIso);
  if (Number.isNaN(startDate.getTime())) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'startIso', issue: 'Invalid start timestamp.' }],
    });
  }
  const safeCount =
    input.frequency === 'none' ? 1 : Math.min(12, Math.max(1, Math.trunc(input.count)));
  const results: string[] = [];

  for (let i = 0; i < safeCount; i++) {
    const d = new Date(startDate.getTime());
    if (input.frequency === 'weekly') {
      d.setUTCDate(d.getUTCDate() + i * 7);
    } else if (input.frequency === 'biweekly') {
      d.setUTCDate(d.getUTCDate() + i * 14);
    } else if (input.frequency === 'monthly') {
      d.setUTCMonth(d.getUTCMonth() + i);
    }
    results.push(d.toISOString());
  }

  return results;
}

export interface CalendarDayBucket {
  readonly isoDate: string;
  readonly dayLabel: string;
  readonly dayNumber: number;
  readonly isToday: boolean;
}

const WEEKDAY_LABELS_ES = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'] as const;
const WEEKDAY_LABELS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/**
 * Builds a 7-day calendar strip starting on Monday of the anchor date's week.
 */
export function buildCalendarWeekDays(
  anchorIso: string,
  locale: 'es' | 'en' = 'es',
): readonly CalendarDayBucket[] {
  const anchor = new Date(anchorIso);
  const todayStr = anchor.toISOString().slice(0, 10);
  const utcDay = anchor.getUTCDay();
  const mondayOffset = utcDay === 0 ? -6 : 1 - utcDay;
  const labels = locale === 'es' ? WEEKDAY_LABELS_ES : WEEKDAY_LABELS_EN;

  const days: CalendarDayBucket[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(anchor.getTime());
    d.setUTCDate(anchor.getUTCDate() + mondayOffset + i);
    const isoDate = d.toISOString().slice(0, 10);
    days.push({
      isoDate,
      dayLabel: labels[d.getUTCDay()] ?? 'Lun',
      dayNumber: d.getUTCDate(),
      isToday: isoDate === todayStr,
    });
  }
  return days;
}

/**
 * Builds all calendar days for a given UTC year and 0-indexed month.
 */
export function buildCalendarMonthDays(
  year: number,
  monthZeroIndexed: number,
  todayIso: string,
  locale: 'es' | 'en' = 'es',
): readonly CalendarDayBucket[] {
  const todayStr = todayIso.slice(0, 10);
  const labels = locale === 'es' ? WEEKDAY_LABELS_ES : WEEKDAY_LABELS_EN;
  const daysInMonth = new Date(Date.UTC(year, monthZeroIndexed + 1, 0)).getUTCDate();

  const days: CalendarDayBucket[] = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(Date.UTC(year, monthZeroIndexed, day));
    const isoDate = d.toISOString().slice(0, 10);
    days.push({
      isoDate,
      dayLabel: labels[d.getUTCDay()] ?? 'Lun',
      dayNumber: day,
      isToday: isoDate === todayStr,
    });
  }
  return days;
}
