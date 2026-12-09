import { createConfigBasedProbes } from '@/adapters/contracts';
import { getServerEnv } from '@/shared/config/env';
import { resolveFeatureFlags } from '@/shared/feature-flags';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { toUtcIsoString } from '@/shared/kernel/time';
import { getLogger, redMetrics } from '@/shared/observability';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const startedAt = performance.now();
  const { requestId, locale } = extractRequestContext(request);
  const env = getServerEnv();
  const logger = getLogger();
  const nowUtc = toUtcIsoString(new Date());

  const probes = createConfigBasedProbes({
    hasDatabaseUrl: Boolean(env.DATABASE_URL),
    hasRedisUrl: Boolean(env.REDIS_URL),
  });

  const checks = await Promise.all(probes.map((probe) => probe.checkHealth()));
  const authorityBlocked =
    env.APP_ENV === 'production' &&
    checks.some((check) => check.authority && check.state !== 'ready');

  const response = authorityBlocked
    ? jsonError(new AppError('SERVICE_UNAVAILABLE'), { requestId, locale })
    : jsonSuccess(
        {
          service: 'barbetheus',
          status: checks.every((c) => c.state === 'ready')
            ? ('ready' as const)
            : ('degraded' as const),
          release: env.APP_RELEASE,
          env: env.APP_ENV,
          timestamp: nowUtc,
          checks,
          featureFlags: resolveFeatureFlags(env),
        },
        { requestId },
      );

  const durationMs = performance.now() - startedAt;
  redMetrics.record({
    route: '/api/v1/ready',
    method: 'GET',
    statusCode: response.status,
    durationMs,
    recordedAt: nowUtc,
  });

  logger.info('http.request.completed', {
    requestId,
    context: {
      route: '/api/v1/ready',
      method: 'GET',
      statusCode: response.status,
      durationMs: Math.round(durationMs * 100) / 100,
    },
  });

  return response;
}
