import { getServerEnv } from '@/shared/config/env';
import { extractRequestContext, jsonSuccess } from '@/shared/http/response';
import { toUtcIsoString } from '@/shared/kernel/time';
import { getLogger, redMetrics } from '@/shared/observability';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const startedAt = performance.now();
  const { requestId } = extractRequestContext(request);
  const env = getServerEnv();
  const logger = getLogger();
  const nowUtc = toUtcIsoString(new Date());

  const response = jsonSuccess(
    {
      service: 'barbetheus',
      status: 'ok' as const,
      release: env.APP_RELEASE,
      env: env.APP_ENV,
      timestamp: nowUtc,
    },
    { requestId },
  );

  const durationMs = performance.now() - startedAt;
  redMetrics.record({
    route: '/api/v1/health',
    method: 'GET',
    statusCode: response.status,
    durationMs,
    recordedAt: nowUtc,
  });

  logger.info('http.request.completed', {
    requestId,
    context: {
      route: '/api/v1/health',
      method: 'GET',
      statusCode: response.status,
      durationMs: Math.round(durationMs * 100) / 100,
    },
  });

  return response;
}
