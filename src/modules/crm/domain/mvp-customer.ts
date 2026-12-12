import { z } from 'zod';

export const normalizeEmail = (value?: string | null) => value?.trim().toLowerCase() || null;
export const normalizePhone = (value?: string | null) => value?.replace(/\D/g, '') || null;
export const customerContactSchema = z
  .object({
    fullName: z.string().trim().min(1).max(120),
    email: z.string().trim().email().max(254).nullable(),
    phone: z
      .string()
      .trim()
      .regex(/^\+?[0-9 ()-]{7,25}$/)
      .refine((value) => {
        const size = normalizePhone(value)?.length ?? 0;
        return size >= 7 && size <= 15;
      })
      .nullable(),
    preferredResourceId: z.string().uuid().nullable(),
  })
  .strict();
export const createMvpCustomerSchema = customerContactSchema.refine(
  (value) => Boolean(value.email || value.phone),
  { message: 'At least one contact is required.' },
);
export const updateMvpCustomerSchema = customerContactSchema
  .extend({
    expectedVersion: z.number().int().positive(),
  })
  .refine((value) => Boolean(value.email || value.phone), {
    message: 'At least one contact is required.',
  });
export const mvpCustomerSearchSchema = z
  .object({
    query: z.string().trim().max(120).default(''),
    after: z.string().uuid().optional(),
  })
  .strict();
export const mvpCustomerNoteSchema = z
  .object({
    body: z.string().trim().min(1).max(1000),
    purpose: z.enum(['service_preference', 'operational']),
    visibility: z.enum(['staff', 'manager_only']),
  })
  .strict();
export const mvpCustomerHistorySchema = z.object({
  before: z.string().uuid().optional(),
});
