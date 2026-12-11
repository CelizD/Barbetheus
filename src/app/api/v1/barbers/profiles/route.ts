import { getAppPostgresPool } from '@/adapters/postgres/client';
import {
  listRankedBarberProfiles,
  upsertBarberProfile,
} from '@/modules/catalog/application/barber-profiles-service';
import { upsertBarberProfileSchema } from '@/modules/catalog/domain/barber-profiles';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const url = new URL(request.url);
    const branchId = url.searchParams.get('branchId') ?? undefined;
    const profiles = await listRankedBarberProfiles(pool, actor, branchId);
    return jsonSuccess({ profiles }, { requestId });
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

    const parsed = upsertBarberProfileSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const profile = await upsertBarberProfile(pool, actor, parsed.data);
    return jsonSuccess(profile, { requestId, status: parsed.data.id ? 200 : 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
