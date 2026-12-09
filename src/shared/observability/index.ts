import { getServerEnv } from '@/shared/config/env';
import { createLogger, type Logger } from './logger';
import { redMetrics, RedMetricsCollector, type HttpMetricSample } from './metrics';

let defaultLogger: Logger | null = null;

export function getLogger(): Logger {
  if (!defaultLogger) {
    const env = getServerEnv();
    defaultLogger = createLogger({
      level: env.LOG_LEVEL,
      release: env.APP_RELEASE,
      env: env.APP_ENV,
      tenantHashSalt: env.TENANT_HASH_SALT,
    });
  }
  return defaultLogger;
}

export function resetLoggerForTesting(): void {
  defaultLogger = null;
}

export { createLogger, redMetrics, RedMetricsCollector };
export type { Logger, HttpMetricSample };
