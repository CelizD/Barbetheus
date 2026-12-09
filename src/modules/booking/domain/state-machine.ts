import { AppError } from '@/shared/http/errors';

/**
 * Canonical appointment states (MASTER_SPECIFICATION.md §6, BOOKING_ENGINE.md §5).
 */
export const APPOINTMENT_STATUSES = [
  'hold',
  'pending',
  'confirmed',
  'checked_in',
  'in_service',
  'completed',
  'cancelled',
  'no_show',
  'expired',
] as const;

export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const TERMINAL_APPOINTMENT_STATUSES: ReadonlySet<AppointmentStatus> = new Set([
  'completed',
  'cancelled',
  'no_show',
  'expired',
]);

const ALLOWED_TRANSITIONS: Readonly<Record<AppointmentStatus, readonly AppointmentStatus[]>> =
  Object.freeze({
    hold: ['pending', 'confirmed', 'expired'],
    pending: ['confirmed', 'cancelled', 'expired'],
    confirmed: ['checked_in', 'cancelled', 'no_show'],
    checked_in: ['in_service', 'cancelled'],
    in_service: ['completed'],
    completed: [],
    cancelled: [],
    no_show: [],
    expired: [],
  });

export function isTerminalAppointmentStatus(status: AppointmentStatus): boolean {
  return TERMINAL_APPOINTMENT_STATUSES.has(status);
}

export function canTransitionAppointment(from: AppointmentStatus, to: AppointmentStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertAppointmentTransition(from: AppointmentStatus, to: AppointmentStatus): void {
  if (!canTransitionAppointment(from, to)) {
    throw new AppError('INVALID_STATE_TRANSITION', {
      details: [{ field: 'status', issue: `Transition from "${from}" to "${to}" is not allowed.` }],
    });
  }
}
