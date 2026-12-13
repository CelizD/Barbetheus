import { z } from 'zod';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import {
  getBookingWhatsAppSettings,
  setBookingWhatsAppSettings,
} from '@/modules/messaging/application/booking-whatsapp';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    return jsonSuccess(await getBookingWhatsAppSettings(pool, actor), { requestId });
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
export async function PUT(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const parsed = z
      .object({ enabled: z.boolean() })
      .strict()
      .safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(
      await setBookingWhatsAppSettings(pool, actor, parsed.data.enabled, requestId),
      { requestId },
    );
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
