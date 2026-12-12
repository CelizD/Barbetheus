import { z } from 'zod';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import {
  listLoyaltyAchievements,
  unlockLoyaltyAchievement,
} from '@/modules/iam/application/wave7-webauthn-service';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

const createSchema = z.object({
  customerName: z.string().trim().min(2).max(120),
  badgeCode: z
    .string()
    .trim()
    .regex(/^[a-z0-9_-]{3,40}$/),
  title: z.string().trim().min(2).max(120),
  pointsBonus: z.number().int().min(0).max(10000).optional(),
});

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const items = await listLoyaltyAchievements(pool, actor);
    return jsonSuccess({ items }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    const item = await unlockLoyaltyAchievement(pool, actor, parsed.data);
    return jsonSuccess({ item }, { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
