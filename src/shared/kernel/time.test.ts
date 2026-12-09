import { describe, expect, it } from 'vitest';
import {
  FixedClock,
  SystemClock,
  formatInTimeZone,
  isValidIanaTimeZone,
  toUtcIsoString,
} from './time';

describe('Time kernel (ADR-005)', () => {
  it('supports injectable FixedClock and SystemClock', () => {
    const clock = new FixedClock('2026-12-08T18:00:00.000Z');
    expect(toUtcIsoString(clock.now())).toBe('2026-12-08T18:00:00.000Z');
    clock.advanceByMs(60_000);
    expect(toUtcIsoString(clock.now())).toBe('2026-12-08T18:01:00.000Z');

    const sys = new SystemClock();
    expect(sys.now()).toBeInstanceOf(Date);

    expect(() => new FixedClock('not-a-date')).toThrow(RangeError);
    expect(() => toUtcIsoString(new Date('invalid'))).toThrow(RangeError);
  });

  it('validates IANA time zones and formats dates explicitly', () => {
    expect(isValidIanaTimeZone('America/Mexico_City')).toBe(true);
    expect(isValidIanaTimeZone('UTC')).toBe(true);
    expect(isValidIanaTimeZone('')).toBe(false);
    expect(isValidIanaTimeZone(' America/Mexico_City ')).toBe(false);
    expect(isValidIanaTimeZone('Mars/Olympus_Mons')).toBe(false);

    const instant = new Date('2026-12-08T18:30:00.000Z');
    const esFormatted = formatInTimeZone(instant, 'America/Mexico_City', 'es');
    const enFormatted = formatInTimeZone(instant, 'America/New_York', 'en');
    expect(esFormatted.length).toBeGreaterThan(0);
    expect(enFormatted.length).toBeGreaterThan(0);
    expect(() => formatInTimeZone(instant, 'Invalid/Zone', 'es')).toThrow();
  });
});
