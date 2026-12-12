import { z } from 'zod';
import { AppError } from '@/shared/http/errors';

// A deliberate per-operation ceiling keeps every supported amount within exact JS integers.
const amount = z.number().int().min(0).max(1_000_000_000_000);
export const mvpCashOpenSchema = z.object({ openingFloatMinor: amount }).strict();
export const mvpCashCloseSchema = z
  .object({
    sessionId: z.string().uuid(),
    expectedVersion: z.number().int().positive(),
    countedCashMinor: amount,
    reason: z.string().trim().max(240).optional(),
  })
  .strict();
export const mvpCheckoutSchema = z
  .object({
    appointmentId: z.string().uuid(),
    expectedAppointmentVersion: z.number().int().positive(),
    cashSessionId: z.string().uuid(),
    expectedTotalMinor: amount,
    method: z.enum(['cash', 'card', 'transfer']),
    tipMinor: amount,
    emailReceipt: z.boolean(),
  })
  .strict();

export function safeMinor(value: string | number | bigint): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new AppError('RULE_VIOLATION');
  return parsed;
}
