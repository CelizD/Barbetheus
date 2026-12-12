import { getAppPostgresPool } from '@/adapters/postgres/client';
import {
  recoveryCodeSchema,
  resolveRequestActor,
  totpCodeSchema,
  verifyMfaChallenge,
  verifyRecoveryCode,
} from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const meta = { requestId, clientIp: request.headers.get('x-forwarded-for') };
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }
    // A lost authenticator is answered with a one-time recovery code instead of a TOTP code.
    const recovery = recoveryCodeSchema.safeParse(body);
    if (recovery.success) {
      return jsonSuccess(await verifyRecoveryCode(pool, actor, recovery.data.recoveryCode, meta), {
        requestId,
      });
    }
    const parsed = totpCodeSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    return jsonSuccess(await verifyMfaChallenge(pool, actor, parsed.data.code, meta), {
      requestId,
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
