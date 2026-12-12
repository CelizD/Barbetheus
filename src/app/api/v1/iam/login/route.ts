import { getAppPostgresPool } from '@/adapters/postgres/client';
import {
  authenticateStaffByEmailPassword,
  staffLoginSchema,
} from '@/modules/iam/application/staff-auth-service';
import { deliverSession } from '@/modules/iam/application/session-delivery';
import { clientIpFromHeaders } from '@/modules/iam/application/rate-limit';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }

    const parsed = staffLoginSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const result = await authenticateStaffByEmailPassword(pool, parsed.data, {
      clientIp: clientIpFromHeaders(request.headers),
    });
    const delivered = deliverSession(request, result);
    return jsonSuccess(delivered.body, { requestId, headers: delivered.headers });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
