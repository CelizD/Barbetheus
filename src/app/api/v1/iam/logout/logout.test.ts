import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '@/shared/http/errors';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  actor: vi.fn(),
  revoke: vi.fn(),
  pool: vi.fn(() => ({})),
}));

vi.mock('@/adapters/postgres/client', () => ({ getAppPostgresPool: mocks.pool }));
vi.mock('@/modules/iam', async () => ({
  resolveRequestActor: mocks.actor,
  buildSessionCookieHeader: (await import('@/modules/iam/domain/session')).buildSessionCookieHeader,
}));
vi.mock('@/modules/iam/application/wave4-security-service', () => ({
  revokeSessionById: mocks.revoke,
}));

const request = () => new Request('http://localhost:3000/api/v1/iam/logout', { method: 'POST' });

describe('MVP-11 logout reports only verified revocation or an inactive session', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.actor.mockResolvedValue({ sessionId: 'synthetic-session' });
  });

  it('revokes the current session and clears its cookie', async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect((await response.json()).data.revoked).toBe(true);
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(mocks.revoke).toHaveBeenCalledTimes(1);
  });

  it('clears an already inactive session without revocation', async () => {
    mocks.actor.mockRejectedValue(new AppError('UNAUTHORIZED'));
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect((await response.json()).data.revoked).toBe(false);
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('does not swallow CSRF errors', async () => {
    mocks.actor.mockRejectedValue(new AppError('FORBIDDEN'));
    const response = await POST(request());
    expect(response.status).toBe(403);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('does not claim logout when database revocation fails', async () => {
    mocks.revoke.mockRejectedValue(new Error('synthetic database failure'));
    const response = await POST(request());
    expect(response.status).toBe(500);
    expect(response.headers.get('set-cookie')).toBeNull();
  });
});
