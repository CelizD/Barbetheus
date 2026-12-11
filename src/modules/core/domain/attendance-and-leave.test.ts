import { describe, expect, it } from 'vitest';
import { calculateLeaveDays, calculateWorkedMinutes } from './attendance-and-leave';

describe('Staff Attendance Time-Clock & Leave Requests (Wave 2)', () => {
  it('computes net worked minutes and formatted hours minus break', () => {
    const res = calculateWorkedMinutes({
      clockInIso: '2026-12-11T16:00:00.000Z',
      clockOutIso: '2026-12-12T00:30:00.000Z',
      breakMinutes: 45,
    });
    expect(res.grossMinutes).toBe(510);
    expect(res.netWorkedMinutes).toBe(465);
    expect(res.formatted).toBe('7h 45m');

    expect(() =>
      calculateWorkedMinutes({
        clockInIso: '2026-12-11T18:00:00.000Z',
        clockOutIso: '2026-12-11T16:00:00.000Z',
      }),
    ).toThrow();
  });

  it('computes inclusive calendar days for leave requests', () => {
    expect(calculateLeaveDays('2026-12-20', '2026-12-20')).toBe(1);
    expect(calculateLeaveDays('2026-12-20', '2026-12-24')).toBe(5);
    expect(() => calculateLeaveDays('2026-12-24', '2026-12-20')).toThrow();
  });
});
