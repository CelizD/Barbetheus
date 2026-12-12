import { afterEach, describe, expect, it, vi } from 'vitest';
import { stripeConfigFromEnv } from '@/adapters/stripe/config';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { isAuthorizedCronRequest } from './cron-auth';
import { AppError } from './errors';
import { jsonError } from './response';
import { clearSessionCookieHeader, jsonSessionSuccess } from './session-transport';
import { createRequestId } from '@/shared/kernel/ids';

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCacheForTesting();
});

const requestId = createRequestId();
const pgError = (message: string) => Object.assign(new Error(message), { code: 'P0402' });

describe('jsonError maps database plan-gate errors (SQLSTATE P0402)', () => {
  it('suspended -> 402 SUBSCRIPTION_INACTIVE with a localized message', async () => {
    const res = jsonError(pgError('SUSPENDED:subscription is suspended (BR-070)'), {
      requestId,
      locale: 'en',
    });
    expect(res.status).toBe(402);
    const body = (await res.json()) as {
      error: { code: string; message: string; details: unknown[] };
    };
    expect(body.error.code).toBe('SUBSCRIPTION_INACTIVE');
    expect(body.error.message).toMatch(/suspended or canceled/);
    expect(JSON.stringify(body.error.details)).toContain('subscription is suspended');
  });

  it('plan limit -> 422 RULE_VIOLATION; other pg errors stay 500', async () => {
    const limit = jsonError(pgError('PLAN_LIMIT:branch limit reached (1/1)'), {
      requestId,
      locale: 'es',
    });
    expect(limit.status).toBe(422);
    expect(
      jsonError(Object.assign(new Error('boom'), { code: '23505' }), { requestId, locale: 'es' })
        .status,
    ).toBe(500);
    expect(jsonError(new AppError('NOT_FOUND'), { requestId, locale: 'es' }).status).toBe(404);
    expect(jsonError(pgError(''), { requestId, locale: 'es' }).status).toBe(422);
  });
});

describe('isAuthorizedCronRequest', () => {
  const secret = 'cron-secret-0123456789';
  const req = (auth?: string) =>
    new Request('http://localhost/x', { headers: auth ? { authorization: auth } : {} });
  it('accepts only the exact bearer secret (≥16 chars)', () => {
    expect(isAuthorizedCronRequest(req(`Bearer ${secret}`), secret)).toBe(true);
    expect(isAuthorizedCronRequest(req(`Bearer ${secret}x`), secret)).toBe(false);
    expect(isAuthorizedCronRequest(req(`Bearer ${'y'.repeat(secret.length)}`), secret)).toBe(false);
    expect(isAuthorizedCronRequest(req(secret), secret)).toBe(false);
    expect(isAuthorizedCronRequest(req(), secret)).toBe(false);
    expect(isAuthorizedCronRequest(req('Bearer short'), 'short')).toBe(false);
    expect(isAuthorizedCronRequest(req(`Bearer ${secret}`), undefined)).toBe(false);
  });
});

describe('stripeConfigFromEnv', () => {
  it('is null without a key and carries price ids when configured', () => {
    vi.stubEnv('STRIPE_SECRET_KEY', '');
    resetEnvCacheForTesting();
    expect(stripeConfigFromEnv()).toBeNull();
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_' + 'z'.repeat(12));
    vi.stubEnv('STRIPE_PRICE_GROWTH', 'price_g');
    resetEnvCacheForTesting();
    expect(stripeConfigFromEnv()).toMatchObject({ priceIds: { growth: 'price_g' } });
  });
});

describe('session transport', () => {
  const data = { sessionToken: 'tok_'.padEnd(40, 'a'), tenantId: 't-1' };
  const req = (headers: Record<string, string> = {}) =>
    new Request('http://localhost/x', { method: 'POST', headers });

  it('moves the token to an HttpOnly cookie in production (Secure only over https)', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.test');
    resetEnvCacheForTesting();
    const res = jsonSessionSuccess(req(), data, { requestId });
    expect(JSON.stringify(await res.json())).not.toContain('tok_');
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    const opt = jsonSessionSuccess(req({ 'x-return-session-token': '1' }), data, {
      requestId,
      status: 201,
    });
    expect(opt.status).toBe(201);
    expect(((await opt.json()) as { data: { sessionToken: string } }).data.sessionToken).toBe(
      data.sessionToken,
    );
    expect(clearSessionCookieHeader()).toMatch(/Max-Age=0/);
  });

  it('sets no cookie when the payload carries no session', () => {
    vi.stubEnv('NODE_ENV', 'production');
    resetEnvCacheForTesting();
    const res = jsonSessionSuccess(req(), {} as { sessionToken?: string }, { requestId });
    expect(res.headers.get('set-cookie')).toBeNull();
  });
});
