import { describe, expect, it } from 'vitest';
import { guestBookingSchema } from '../application/public-booking-service';
import { agendaQuerySchema } from '../application/mvp-agenda';

describe('MVP booking boundaries', () => {
  const guest = {
    slotToken: 'synthetic-slot-token',
    customerName: 'Test Guest',
    customerEmail: 'guest@example.test',
    customerPhone: '+52 555 000 1234',
    notifyEmail: true,
  };
  it('accepts only contact data and a signed slot token shape', () => {
    expect(guestBookingSchema.safeParse(guest).success).toBe(true);
    expect(guestBookingSchema.safeParse({ ...guest, tenantId: 'foreign' }).success).toBe(false);
    expect(guestBookingSchema.safeParse({ ...guest, customerPhone: '-------' }).success).toBe(
      false,
    );
    expect(guestBookingSchema.safeParse({ ...guest, customerEmail: 'bad' }).success).toBe(false);
  });
  it('limits the calendar to valid local dates and daily or weekly views', () => {
    expect(agendaQuerySchema.safeParse({ date: '2030-02-29', days: 1 }).success).toBe(false);
    expect(agendaQuerySchema.safeParse({ date: '2030-02-28', days: 7 }).success).toBe(true);
    expect(agendaQuerySchema.safeParse({ days: 8 }).success).toBe(false);
  });
});
