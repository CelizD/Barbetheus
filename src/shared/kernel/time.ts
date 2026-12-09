import { z } from 'zod';

/**
 * Injectable clock abstraction for deterministic tests (TESTING_SPECIFICATION.md §6).
 */
export interface Clock {
  now(): Date;
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

export class FixedClock implements Clock {
  private current: Date;

  constructor(initialIsoUtc: string) {
    const parsed = new Date(initialIsoUtc);
    if (Number.isNaN(parsed.getTime())) {
      throw new RangeError(`Invalid ISO timestamp for FixedClock: ${initialIsoUtc}`);
    }
    this.current = parsed;
  }

  now(): Date {
    return new Date(this.current.getTime());
  }

  advanceByMs(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export function isValidIanaTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.trim() !== timeZone) {
    return false;
  }
  try {
    Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

export const ianaTimeZoneSchema = z
  .string()
  .min(1)
  .refine(isValidIanaTimeZone, { message: 'Invalid IANA time zone identifier.' });

/**
 * Serializes a Date into canonical UTC RFC 3339 format (ADR-005).
 */
export function toUtcIsoString(date: Date): string {
  if (Number.isNaN(date.getTime())) {
    throw new RangeError('Cannot serialize invalid Date to UTC ISO string.');
  }
  return date.toISOString();
}

/**
 * Formats a UTC instant in an explicit IANA time zone for user-facing display (ADR-005, NFR-007).
 */
export function formatInTimeZone(date: Date, timeZone: string, locale: 'es' | 'en' = 'es'): string {
  ianaTimeZoneSchema.parse(timeZone);
  return new Intl.DateTimeFormat(locale === 'es' ? 'es-MX' : 'en-US', {
    timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}
