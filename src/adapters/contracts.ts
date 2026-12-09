/**
 * External integration adapter contracts (AGENTS.md §5, MASTER_SPECIFICATION.md §8).
 * Every adapter declares health status, timeout boundaries, and degraded mode behavior.
 */
export type AdapterHealthState = 'ready' | 'degraded' | 'unconfigured';

export interface AdapterHealthCheck {
  readonly adapter: 'postgres' | 'redis' | 'payments' | 'messaging';
  readonly state: AdapterHealthState;
  readonly authority: boolean;
  readonly detail: string;
}

export interface HealthProbe {
  checkHealth(): Promise<AdapterHealthCheck>;
}

export function createConfigBasedProbes(config: {
  hasDatabaseUrl: boolean;
  hasRedisUrl: boolean;
}): readonly HealthProbe[] {
  return [
    {
      async checkHealth(): Promise<AdapterHealthCheck> {
        return {
          adapter: 'postgres',
          state: config.hasDatabaseUrl ? 'ready' : 'unconfigured',
          authority: true,
          detail: config.hasDatabaseUrl
            ? 'DATABASE_URL configured (connection pooling enabled in Phase 02).'
            : 'DATABASE_URL not set; required for persistence.',
        };
      },
    },
    {
      async checkHealth(): Promise<AdapterHealthCheck> {
        return {
          adapter: 'redis',
          state: config.hasRedisUrl ? 'ready' : 'degraded',
          authority: false,
          detail: config.hasRedisUrl
            ? 'REDIS_URL configured (auxiliary cache/rate-limit).'
            : 'REDIS_URL not set; running in degraded auxiliary mode (ADR-002).',
        };
      },
    },
  ];
}
