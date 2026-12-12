import { getAppPostgresPool } from '@/adapters/postgres/client';
import { getOwnerPortalSettings, upsertPortalBranding } from '@/modules/core';
import { z } from 'zod';
import { safeBrandingSchema } from '@/modules/core/domain/branding';
import { assertInteractiveSession, resolveRequestActor } from '@/modules/iam';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'legacy')
      throw new AppError('NOT_FOUND');
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const profile = await getOwnerPortalSettings(pool, actor);
    return jsonSuccess(profile, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function PUT(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'legacy')
      throw new AppError('NOT_FOUND');
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    assertInteractiveSession(actor);
    if (actor.role !== 'owner') throw new AppError('FORBIDDEN');
    const body = await request.json().catch(() => null);
    // Keep the existing safe-branding service as the single authority for branding writes.
    const validation = safeBrandingSchema.extend({ publicEnabled: z.boolean() }).safeParse(body);
    if (!validation.success) throw new AppError('VALIDATION_ERROR');
    const result = await upsertPortalBranding(pool, actor, validation.data, { requestId });
    return jsonSuccess(result, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
