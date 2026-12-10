import { timingSafeEqual } from 'node:crypto';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

function isAuthorizedCronRequest(request: Request, expectedSecret: string | undefined): boolean {
  if (!expectedSecret || expectedSecret.length < 16) {
    return false;
  }
  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const provided = authHeader.slice('Bearer '.length);
  const expectedBuf = Buffer.from(expectedSecret, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, providedBuf);
}

async function handleCronDispatch(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const env = getServerEnv();
    if (!isAuthorizedCronRequest(request, env.CRON_SECRET)) {
      throw new AppError('UNAUTHORIZED');
    }

    const pool = getAppPostgresPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const claimed = await client.query<{ id: string; event_type: string }>(
        `WITH due AS (
           SELECT id
           FROM audit.outbox_events
           WHERE status = 'pending'
             AND available_at <= now()
           ORDER BY created_at ASC
           LIMIT 50
           FOR UPDATE SKIP LOCKED
         )
         UPDATE audit.outbox_events o
         SET status = 'published',
             attempts = o.attempts + 1,
             published_at = now()
         FROM due
         WHERE o.id = due.id
         RETURNING o.id, o.event_type`,
      );
      await client.query('COMMIT');

      return jsonSuccess(
        {
          processedCount: claimed.rows.length,
          eventIds: claimed.rows.map((r) => r.id),
          whatsappConfigured: Boolean(env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID),
        },
        { requestId, status: 200 },
      );
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function GET(request: Request) {
  return handleCronDispatch(request);
}

export async function POST(request: Request) {
  return handleCronDispatch(request);
}
