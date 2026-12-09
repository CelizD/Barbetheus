import { describe, expect, it } from 'vitest';
import {
  computeAvailableSlots,
  intervalsOverlap,
  signSlotToken,
  verifySlotToken,
} from './availability';
import {
  assertAppointmentTransition,
  canTransitionAppointment,
  isTerminalAppointmentStatus,
} from './state-machine';

describe('Booking domain: state machine, half-open availability & slot tokens (T-BOOK)', () => {
  it('enforces canonical appointment state transitions and terminal immutability (BR-018)', () => {
    expect(canTransitionAppointment('hold', 'confirmed')).toBe(true);
    expect(canTransitionAppointment('confirmed', 'checked_in')).toBe(true);
    expect(canTransitionAppointment('checked_in', 'in_service')).toBe(true);
    expect(canTransitionAppointment('in_service', 'completed')).toBe(true);
    expect(canTransitionAppointment('confirmed', 'cancelled')).toBe(true);
    expect(canTransitionAppointment('confirmed', 'no_show')).toBe(true);

    // Terminal states cannot be reopened
    for (const terminal of ['completed', 'cancelled', 'no_show', 'expired'] as const) {
      expect(isTerminalAppointmentStatus(terminal)).toBe(true);
      expect(() => assertAppointmentTransition(terminal, 'confirmed')).toThrow();
    }

    // Invalid skip
    expect(() => assertAppointmentTransition('confirmed', 'completed')).toThrow();
  });

  it('computes deterministic half-open [start, end) slots respecting contiguous boundaries and buffers (BR-010, BR-011)', () => {
    const t = (hhmm: string) => new Date(`2026-12-15T${hhmm}:00Z`).getTime();

    // Half-open contiguous check: [10:00, 10:30) and [10:30, 11:00) do NOT overlap
    expect(
      intervalsOverlap(
        { startMs: t('10:00'), endMs: t('10:30') },
        { startMs: t('10:30'), endMs: t('11:00') },
      ),
    ).toBe(false);
    expect(
      intervalsOverlap(
        { startMs: t('10:00'), endMs: t('10:31') },
        { startMs: t('10:30'), endMs: t('11:00') },
      ),
    ).toBe(true);

    // Working window 09:00-11:00, blocked 09:30-10:00, 30m service, 0 buffers, 30m step
    const slots = computeAvailableSlots({
      workingWindows: [{ startMs: t('09:00'), endMs: t('11:00') }],
      blockedIntervals: [{ startMs: t('09:30'), endMs: t('10:00') }],
      serviceDurationMinutes: 30,
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 0,
      slotIncrementMinutes: 30,
      earliestStartMs: t('08:00'),
    });

    expect(
      slots.map((s) => [
        new Date(s.occupiedStartMs).toISOString(),
        new Date(s.occupiedEndMs).toISOString(),
      ]),
    ).toEqual([
      ['2026-12-15T09:00:00.000Z', '2026-12-15T09:30:00.000Z'],
      ['2026-12-15T10:00:00.000Z', '2026-12-15T10:30:00.000Z'],
      ['2026-12-15T10:30:00.000Z', '2026-12-15T11:00:00.000Z'],
    ]);

    // With 10m bufferAfter, a 30m service occupies 40m total inside 09:00-10:00
    const buffered = computeAvailableSlots({
      workingWindows: [{ startMs: t('09:00'), endMs: t('10:00') }],
      blockedIntervals: [],
      serviceDurationMinutes: 30,
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 10,
      slotIncrementMinutes: 15,
      earliestStartMs: t('08:00'),
    });
    expect(buffered).toHaveLength(2); // 09:00 (ends 09:40) and 09:15 (ends 09:55)
  });

  it('signs and verifies slot tokens and rejects tampered or expired tokens', () => {
    const secret = 'test-signing-secret';
    const now = Date.now();
    const token = signSlotToken(
      {
        tenantId: 't1',
        branchId: 'b1',
        resourceId: 'r1',
        serviceId: 's1',
        serviceVersionId: 'sv1',
        startAt: '2026-12-15T10:00:00.000Z',
        endAt: '2026-12-15T10:30:00.000Z',
        exp: now + 60_000,
      },
      secret,
    );

    expect(verifySlotToken(token, secret, now)?.resourceId).toBe('r1');
    expect(verifySlotToken(token, secret, now + 120_000)).toBeNull(); // expired
    expect(verifySlotToken(`${token}tampered`, secret, now)).toBeNull(); // invalid sig
    expect(verifySlotToken('malformed', secret, now)).toBeNull();
  });
});
