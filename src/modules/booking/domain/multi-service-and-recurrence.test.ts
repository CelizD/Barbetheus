import { describe, expect, it } from 'vitest';
import {
  buildCalendarMonthDays,
  buildCalendarWeekDays,
  calculateMultiServiceTotals,
  generateRecurrenceOccurrences,
} from './multi-service-and-recurrence';

describe('Multi-Service Totals, Recurring Appointments & Week/Month Calendar (Wave 1)', () => {
  it('sums multiple services using exact integer minor units and duration', () => {
    const summary = calculateMultiServiceTotals([
      { id: 's1', name: 'Corte Clásico', durationMinutes: 45, priceMinor: 35_000 },
      { id: 's2', name: 'Perfilado de Barba', durationMinutes: 30, priceMinor: 25_000 },
    ]);
    expect(summary.count).toBe(2);
    expect(summary.totalDurationMinutes).toBe(75);
    expect(summary.totalPriceMinor).toBe(60_000);
    expect(summary.combinedLabel).toBe('Corte Clásico + Perfilado de Barba');

    expect(() =>
      calculateMultiServiceTotals([
        { id: 'bad', name: 'Invalid', durationMinutes: 30, priceMinor: -1 },
      ]),
    ).toThrow();
  });

  it('generates weekly, biweekly, monthly, and single recurrence occurrences', () => {
    const base = '2026-12-14T16:00:00.000Z';
    expect(generateRecurrenceOccurrences({ startIso: base, frequency: 'none', count: 5 })).toEqual([
      base,
    ]);

    const weekly = generateRecurrenceOccurrences({ startIso: base, frequency: 'weekly', count: 3 });
    expect(weekly).toEqual([
      '2026-12-14T16:00:00.000Z',
      '2026-12-21T16:00:00.000Z',
      '2026-12-28T16:00:00.000Z',
    ]);

    const biweekly = generateRecurrenceOccurrences({
      startIso: base,
      frequency: 'biweekly',
      count: 2,
    });
    expect(biweekly[1]).toBe('2026-12-28T16:00:00.000Z');

    const monthly = generateRecurrenceOccurrences({
      startIso: base,
      frequency: 'monthly',
      count: 2,
    });
    expect(monthly[1]).toBe('2027-01-14T16:00:00.000Z');

    expect(() =>
      generateRecurrenceOccurrences({ startIso: 'not-a-date', frequency: 'weekly', count: 2 }),
    ).toThrow();
  });

  it('builds 7-day Monday-first week strip and full month grid', () => {
    const weekEs = buildCalendarWeekDays('2026-12-11T12:00:00.000Z', 'es');
    expect(weekEs).toHaveLength(7);
    expect(weekEs[0]?.dayLabel).toBe('Lun');
    expect(weekEs.find((d) => d.isToday)?.isoDate).toBe('2026-12-11');

    const weekEn = buildCalendarWeekDays('2026-12-13T12:00:00.000Z', 'en');
    expect(weekEn[0]?.dayLabel).toBe('Mon');
    expect(weekEn[6]?.isToday).toBe(true);

    const month = buildCalendarMonthDays(2026, 11, '2026-12-11T12:00:00.000Z', 'es');
    expect(month).toHaveLength(31);
    expect(month[10]?.isToday).toBe(true);
  });
});
