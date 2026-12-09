import { describe, expect, it } from 'vitest';
import { createLogger, pseudonymizeTenantId, redactSensitiveData, type LogRecord } from './logger';
import { RedMetricsCollector } from './metrics';

describe('Observability: structured logger & RED metrics (NFR-010, SEC-015)', () => {
  it('redacts sensitive PII and secrets recursively and pseudonymizes tenantId', () => {
    const captured: LogRecord[] = [];
    const logger = createLogger({
      level: 'info',
      release: '0.1.0-test',
      env: 'local',
      tenantHashSalt: 'test-salt-value',
      sink: (_serialized, record) => {
        captured.push(record);
      },
    });

    logger.debug('should-be-filtered');
    logger.info('sale.created', {
      requestId: 'req_12345678',
      tenantId: '550e8400-e29b-41d4-a716-446655440000',
      context: {
        route: '/api/v1/sales',
        email: 'client@example.com',
        phone: '+525500000000',
        authorization: 'Bearer secret-token',
        nested: {
          password: 'do-not-log',
          safeField: 'ok',
        },
        items: [{ cardNumber: '4111', quantity: 1 }],
      },
    });
    logger.warn('rate.limit.approaching');
    logger.error('adapter.failed');

    expect(captured).toHaveLength(3);
    const first = captured[0];
    expect(first?.level).toBe('info');
    expect(first?.requestId).toBe('req_12345678');
    expect(first?.tenantHash).toBe(
      pseudonymizeTenantId('550e8400-e29b-41d4-a716-446655440000', 'test-salt-value'),
    );
    expect(first?.tenantHash).not.toContain('550e8400');

    const serialized = JSON.stringify(first);
    expect(serialized).not.toContain('client@example.com');
    expect(serialized).not.toContain('+525500000000');
    expect(serialized).not.toContain('secret-token');
    expect(serialized).not.toContain('do-not-log');
    expect(serialized).not.toContain('4111');
    expect(first?.context).toMatchObject({
      route: '/api/v1/sales',
      email: '[REDACTED]',
      phone: '[REDACTED]',
      authorization: '[REDACTED]',
      nested: { password: '[REDACTED]', safeField: 'ok' },
      items: [{ cardNumber: '[REDACTED]', quantity: 1 }],
    });
  });

  it('truncates deeply nested objects during redaction', () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: { h: 'too-deep' } } } } } } } };
    const result = redactSensitiveData(deep) as Record<string, unknown>;
    expect(JSON.stringify(result)).toContain('[TRUNCATED]');
  });

  it('collects RED metrics per normalized route', () => {
    const collector = new RedMetricsCollector();
    collector.record({
      route: '/api/v1/health',
      method: 'GET',
      statusCode: 200,
      durationMs: 10,
      recordedAt: '2026-12-08T18:00:00.000Z',
    });
    collector.record({
      route: '/api/v1/health',
      method: 'GET',
      statusCode: 503,
      durationMs: 30,
      recordedAt: '2026-12-08T18:00:01.000Z',
    });

    const snap = collector.snapshot();
    expect(snap['GET /api/v1/health']).toEqual({
      requests: 2,
      errors: 1,
      avgDurationMs: 20,
      maxDurationMs: 30,
    });

    collector.reset();
    expect(collector.snapshot()).toEqual({});
  });
});
