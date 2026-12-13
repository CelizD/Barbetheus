import { getAppPostgresPool } from '@/adapters/postgres/client';
import {
  bookingSetupSchema,
  readBookingSetup,
  writeBookingSetup,
} from '@/modules/booking/application/legacy-booking-setup';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ branchId: string }> };
async function execute(request: Request, context: Context, write: boolean) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { branchId } = await context.params;
    if (!uuidSchema.safeParse(branchId).success) throw new AppError('VALIDATION_ERROR');
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    if (!write) return jsonSuccess(await readBookingSetup(pool, actor, branchId), { requestId });
    const parsed = bookingSetupSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(await writeBookingSetup(pool, actor, branchId, parsed.data, requestId), {
      requestId,
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
export function GET(request: Request, context: Context) {
  return execute(request, context, false);
}
export function PUT(request: Request, context: Context) {
  return execute(request, context, true);
}
