import { describe, expect, it } from 'vitest';
import { mvpSettingsSchema, weeklyHoursSchema } from './mvp-settings';
describe('MVP weekly schedules', () => {
  it('supports closed days, split shifts and adjacent windows', () => {
    expect(weeklyHoursSchema.safeParse([]).success).toBe(true);
    expect(
      weeklyHoursSchema.safeParse([
        { dayOfWeek: 1, startTime: '09:00', endTime: '12:00' },
        { dayOfWeek: 1, startTime: '13:00', endTime: '18:00' },
      ]).success,
    ).toBe(true);
  });
  it('rejects inverted or overlapping hours', () => {
    expect(
      weeklyHoursSchema.safeParse([{ dayOfWeek: 1, startTime: '18:00', endTime: '09:00' }]).success,
    ).toBe(false);
    expect(
      weeklyHoursSchema.safeParse([
        { dayOfWeek: 1, startTime: '09:00', endTime: '13:00' },
        { dayOfWeek: 1, startTime: '12:00', endTime: '14:00' },
      ]).success,
    ).toBe(false);
  });
  it('rejects invalid dates and untrusted resource IDs', () => {
    expect(
      mvpSettingsSchema.safeParse({
        action: 'closure',
        id: '11111111-1111-4111-8111-111111111111',
        resourceId: null,
        date: '2026-02-30',
        reason: 'Festivo',
      }).success,
    ).toBe(false);
    expect(
      mvpSettingsSchema.safeParse({ action: 'hours', resourceId: 'other', hours: [] }).success,
    ).toBe(false);
  });
});
