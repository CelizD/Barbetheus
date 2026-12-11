import { getAppPostgresPool } from '@/adapters/postgres/client';
import { addBarberReview } from '@/modules/catalog/application/barber-profiles-service';
import { createBarberReviewSchema } from '@/modules/catalog/domain/barber-profiles';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { readonly params: Promise<{ readonly profileId: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { profileId } = await context.params;
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }

    const parsed = createBarberReviewSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const result = await addBarberReview(pool, actor, profileId, parsed.data);
    return jsonSuccess(result, { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
