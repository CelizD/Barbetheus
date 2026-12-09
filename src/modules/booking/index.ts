/**
 * Canonical appointment states (MASTER_SPECIFICATION.md §6).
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
