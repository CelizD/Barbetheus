import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mvpApi } from './mvp-api';
import { clearActiveSession, loadActiveSession, saveActiveSession } from './session-store';

beforeEach(() => clearActiveSession());
afterEach(() => {
  clearActiveSession();
  vi.unstubAllGlobals();
});

describe('MVP authenticated HTTP transport', () => {
  it('rejects missing sessions before network access', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(mvpApi('mvp/cash')).rejects.toThrow('Inicia sesión');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('forwards the tenant and bearer and preserves mutation idempotency', async () => {
    saveActiveSession({ tenantId: 'tenant-a', bearerToken: 'test-token' });
    const fetcher = vi.fn().mockResolvedValue(new Response('{"data":{"ok":true}}'));
    vi.stubGlobal('fetch', fetcher);
    expect(
      await mvpApi('mvp/cash/open', {
        method: 'POST',
        body: '{"openingFloatMinor":0}',
        headers: { 'Idempotency-Key': 'test-key' },
      }),
    ).toEqual({ ok: true });
    const [path, options] = fetcher.mock.calls[0] ?? [];
    expect(path).toBe('/api/v1/mvp/cash/open');
    expect(options.headers.get('X-Tenant-Id')).toBe('tenant-a');
    expect(options.headers.get('Authorization')).toBe('Bearer test-token');
    expect(options.headers.get('Idempotency-Key')).toBe('test-key');
    expect(options.headers.get('Content-Type')).toBe('application/json');
    expect(options.cache).toBe('no-store');
  });
  it('clears expired sessions and emits an invalidation event, but preserves forbidden sessions', async () => {
    saveActiveSession({ tenantId: 'tenant-a' });
    const listener = vi.fn();
    window.addEventListener('barbetheus:session-expired', listener);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('{}', { status: 403 }))
        .mockResolvedValueOnce(new Response('{}', { status: 401 })),
    );
    try {
      await expect(mvpApi('mvp/agenda')).rejects.toThrow();
      expect(loadActiveSession()?.tenantId).toBe('tenant-a');
      expect(listener).not.toHaveBeenCalled();
      await expect(mvpApi('mvp/agenda')).rejects.toThrow();
      expect(loadActiveSession()).toBeNull();
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('barbetheus:session-expired', listener);
    }
  });
  it('supports cookie sessions and localized and malformed errors', async () => {
    saveActiveSession({ tenantId: 'tenant-a' });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"Sin permiso"}}', { status: 403 }))
      .mockResolvedValueOnce(new Response('not JSON', { status: 500 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(mvpApi('mvp/cash')).rejects.toThrow('Sin permiso');
    expect(fetcher.mock.calls[0]?.[1].headers.has('Authorization')).toBe(false);
    await expect(mvpApi('mvp/cash')).rejects.toThrow('Operación no disponible (500)');
  });
});
