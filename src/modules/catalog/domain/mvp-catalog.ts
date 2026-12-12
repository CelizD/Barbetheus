import { z } from 'zod';

export const mvpServiceSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(500),
    category: z.enum(['haircut', 'beard', 'combo', 'other']),
    active: z.boolean(),
    durationMinutes: z.number().int().min(1).max(480),
    priceMinor: z.number().int().min(0).max(100_000_000),
    resourceIds: z
      .array(z.string().uuid())
      .max(100)
      .refine((ids) => new Set(ids).size === ids.length),
  })
  .strict();
export type MvpServiceInput = z.infer<typeof mvpServiceSchema>;
