import { getAppPostgresPool } from '@/adapters/postgres/client';
import { clientIpFromHeaders } from '@/modules/iam/application/auth-security-service';
import {
  authenticateStaffByEmailPassword,
  staffLoginSchema,
} from '@/modules/iam/application/staff-auth-service';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError } from '@/shared/http/response';
import { jsonSessionSuccess } from '@/shared/http/session-transport';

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
    return jsonSessionSuccess(request, result, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
