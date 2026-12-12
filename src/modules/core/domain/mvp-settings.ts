import { z } from 'zod';
import { ianaTimeZoneSchema } from '@/shared/kernel/time';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const weeklyHoursSchema = z
  .array(
    z
      .object({
        dayOfWeek: z.number().int().min(0).max(6),
        startTime: hhmm,
        endTime: hhmm,
      })
      .strict(),
  )
  .max(35)
  .superRefine((rows, ctx) => {
    const sorted = [...rows].sort(
      (a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime),
    );
    sorted.forEach((row, i) => {
      const previous = sorted[i - 1];
      if (
        row.endTime <= row.startTime ||
        (previous && previous.dayOfWeek === row.dayOfWeek && previous.endTime > row.startTime)
      ) {
        ctx.addIssue({ code: 'custom', message: 'Horario inválido o solapado.' });
      }
    });
  });
const validDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const time = Date.parse(value + 'T00:00:00Z');
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
  });
export const mvpSettingsSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('profile'),
      name: z.string().trim().min(2).max(120),
      phone: z.string().trim().max(40),
      address: z.string().trim().max(300),
      logoUrl: z
        .string()
        .max(1000)
        .regex(/^https:\/\/[^\s"<>]+$/)
        .or(z.literal('')),
      cancellationPolicy: z.string().max(500),
      noShowPolicy: z.string().max(500),
      timeZone: ianaTimeZoneSchema,
      currency: z.enum(['MXN', 'USD']),
    })
    .strict(),
  z
    .object({
      action: z.literal('hours'),
      resourceId: z.string().uuid().nullable(),
      hours: weeklyHoursSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('closure'),
      id: z.string().uuid(),
      resourceId: z.string().uuid().nullable(),
      date: validDate,
      reason: z.string().trim().min(2).max(200),
    })
    .strict(),
  z.object({ action: z.literal('public_booking'), enabled: z.boolean() }).strict(),
  z.object({ action: z.literal('remove_closure'), id: z.string().uuid() }).strict(),
]);
export type MvpSettingsInput = z.infer<typeof mvpSettingsSchema>;
