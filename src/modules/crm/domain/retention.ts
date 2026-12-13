import { z } from 'zod';

const interval = z.number().int().min(1).max(365);
export const retentionSettingsSchema = z
  .object({
    enabled: z.boolean(),
    intervalDays: interval,
    serviceIds: z.array(z.string().uuid()).max(100),
  })
  .strict()
  .refine(
    (v) =>
      new Set(v.serviceIds).size === v.serviceIds.length && (!v.enabled || v.serviceIds.length > 0),
    {
      message: 'Choose at least one unique service before enabling reminders.',
    },
  );

export const retentionQuerySchema = z
  .object({
    view: z.enum(['alerts', 'customers']).default('alerts'),
    filter: z.enum(['all', 'pending', 'soon', 'contacted', 'snoozed', 'blocked']).default('all'),
    query: z.string().trim().max(120).default(''),
    after: z.string().uuid().optional(),
  })
  .strict();

export const retentionPreferenceSchema = z
  .object({
    customerId: z.string().uuid(),
    intervalDays: interval.nullable(),
    expectedVersion: z.number().int().positive(),
    // Omit phone to keep the current contact. Null explicitly removes it.
    phone: z
      .string()
      .trim()
      .max(25)
      .refine((v) => retentionPhone(v) !== null)
      .nullable()
      .optional(),
    marketingConsent: z.boolean(),
    consentConfirmed: z.boolean(),
  })
  .strict();

export const retentionActionSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('prepare'),
      customerId: z.string().uuid(),
      appointmentId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal('contacted'),
      customerId: z.string().uuid(),
      appointmentId: z.string().uuid(),
      confirmed: z.literal(true),
    })
    .strict(),
  z
    .object({
      action: z.literal('snooze'),
      customerId: z.string().uuid(),
      appointmentId: z.string().uuid(),
      days: z.number().int().min(1).max(30),
    })
    .strict(),
]);

// MX / US: never infer a country code from an unqualified local phone.
export function retentionPhone(value: string | null): string | null {
  if (!value || !/^\+?[0-9 ()-]+$/.test(value.trim())) return null;
  const number = value.trim().replace(/[+ ()-]/g, '');
  return /^(52[0-9]{10}|1[0-9]{10})$/.test(number) ? number : null;
}

export function retentionMessage(name: string, days: number, shop: string, locale: 'es' | 'en') {
  const first = name.trim().split(/\s+/)[0] || name;
  return locale === 'es'
    ? `¡Hola, ${first}! Te saludamos de ${shop}. Han pasado ${days} días desde tu último corte. ¿Te gustaría agendar una nueva cita?`
    : `Hi, ${first}! This is ${shop}. It's been ${days} days since your last haircut. Would you like to schedule another appointment?`;
}

export type RetentionStatus = 'pending' | 'soon' | 'contacted' | 'snoozed' | 'blocked';
export interface RetentionSettings {
  enabled: boolean;
  intervalDays: number;
  serviceIds: string[];
}
export interface RetentionCustomer {
  id: string;
  fullName: string;
  phone: string | null;
  marketingConsent: boolean;
  intervalDays: number | null;
  version: number;
}
export interface RetentionAlert extends RetentionCustomer {
  appointmentId: string;
  branchName: string;
  lastVisitDate: string;
  daysSince: number;
  recommendedInterval: number;
  status: RetentionStatus;
  snoozedUntil: string | null;
  contactedAt: string | null;
  contactAvailable: boolean;
}
export interface RetentionDashboard {
  settings: RetentionSettings;
  services: { id: string; name: string; status: string }[];
  counts: Record<RetentionStatus, number>;
  alerts: RetentionAlert[];
  customers: RetentionCustomer[];
  nextCursor: string | null;
}
