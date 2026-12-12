import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { middleware } from './middleware';

afterEach(() => vi.unstubAllEnvs());

describe('MVP HTTP release gate', () => {
  it('preserves legacy routing when the profile has not been activated', () => {
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'legacy');
    const response = middleware(new NextRequest('https://example.test/api/v1/onboarding'));
    expect(response.headers.get('x-middleware-next')).toBe('1');
  });

  it('allows the booking portal in MVP', () => {
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
    const response = middleware(new NextRequest('https://example.test/book/studio'));
    expect(response.headers.get('x-middleware-next')).toBe('1');
  });

  it('denies direct API calls instead of merely hiding the interface', async () => {
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
    const response = middleware(
      new NextRequest('https://example.test/api/v1/onboarding', {
        method: 'POST',
        headers: { 'x-request-id': 'mvp-test-0001', 'accept-language': 'en' },
      }),
    );
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Not available in this product version.',
        details: [],
        requestId: 'mvp-test-0001',
      },
    });
  });

  it('generates a request ID and returns the Spanish error by default', async () => {
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
    const response = middleware(new NextRequest('https://example.test/api/v1/chat/messages'));
    expect(response.status).toBe(404);
    expect(response.headers.get('X-Request-Id')).toBeTruthy();
    expect((await response.json()).error.message).toBe('No disponible en esta versión.');
  });

  it('blocks access to a deferred page', () => {
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
    expect(middleware(new NextRequest('https://example.test/marketplace')).status).toBe(404);
  });
});
