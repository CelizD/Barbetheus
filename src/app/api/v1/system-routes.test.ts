import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { redMetrics, resetLoggerForTesting } from '@/shared/observability';
import { GET as getHealth } from './health/route';
import { GET as getReady } from './ready/route';

describe('System API v1 endpoints (T-API, ADR-006)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    resetEnvCacheForTesting();
    resetLoggerForTesting();
    redMetrics.reset();
    vi.restoreAllMocks();
  });

  it('GET /api/v1/health returns uniform envelope, X-Request-Id, and records RED metrics', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});

    const request = new Request('http://localhost:3000/api/v1/health', {
      headers: { 'x-request-id': 'req_health_01' },
    });
    const response = await getHealth(request);
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Request-Id')).toBe('req_health_01');
    expect(response.headers.get('Cache-Control')).toBe('no-store');

    const body = await response.json();
    expect(body.meta.requestId).toBe('req_health_01');
    expect(body.data.service).toBe('barbetheus');
    expect(body.data.status).toBe('ok');
    expect(redMetrics.snapshot()['GET /api/v1/health']?.requests).toBe(1);
  });

  it('GET /api/v1/ready reports degraded mode locally when Redis/DB are unconfigured', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    delete process.env.DATABASE_URL;
    delete process.env.REDIS_URL;
    process.env.APP_ENV = 'local';
    resetEnvCacheForTesting();

    const response = await getReady(new Request('http://localhost:3000/api/v1/ready'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.status).toBe('degraded');
    expect(body.data.checks).toHaveLength(2);
    expect(body.data.featureFlags).toEqual({
      publicBookingPortal: false,
      offlineSync: false,
      advisoryAssistant: false,
    });
  });

  it('GET /api/v1/ready reports ready when both DATABASE_URL and REDIS_URL are configured', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    process.env.APP_ENV = 'local';
    process.env.DATABASE_URL = 'postgresql://barbetheus:local@127.0.0.1:5432/barbetheus';
    process.env.REDIS_URL = 'redis://127.0.0.1:6379';
    resetEnvCacheForTesting();

    const response = await getReady(new Request('http://localhost:3000/api/v1/ready'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.status).toBe('ready');
  });
});
