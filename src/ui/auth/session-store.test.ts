import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  endSession,
  loadActiveSession,
  saveActiveSession,
} from './session-store';

afterEach(() => {
  clearActiveSession();
});

describe('session-store (SEC-001)', () => {
  it('never persists a bearer token, only non-secret metadata', () => {
    saveActiveSession({ tenantId: 't-1', bearerToken: 'secret-token-123456', slug: 'norte' });
    const raw = window.sessionStorage.getItem('barbetheus_active_session_v1') ?? '';
    expect(raw).not.toContain('secret-token-123456');
    expect(loadActiveSession()).toEqual({ tenantId: 't-1', slug: 'norte' });
  });

  it('ignores a legacy stored token when loading', () => {
    window.sessionStorage.setItem(
      'barbetheus_active_session_v1',
      JSON.stringify({ tenantId: 't-1', bearerToken: 'legacy-token-123456' }),
    );
    expect(loadActiveSession()).toEqual({ tenantId: 't-1' });
  });

  it('endSession revokes server-side and always clears local state, even offline', async () => {
    saveActiveSession({ tenantId: 't-1' });
    const ok = vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
    expect(await endSession({ scope: 'all', fetchImpl: ok })).toBe(true);
    expect(ok).toHaveBeenCalledWith(
      '/api/v1/iam/logout',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ scope: 'all' }) }),
    );
    expect(loadActiveSession()).toBeNull();

    saveActiveSession({ tenantId: 't-1' });
    const offline = vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    expect(await endSession({ fetchImpl: offline })).toBe(false);
    expect(loadActiveSession()).toBeNull();
  });
});
