import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '@/shared/http/errors';
import { GET, PUT } from './route';

const mocks = vi.hoisted(() => ({ actor: vi.fn(), read: vi.fn(), save: vi.fn(), pool: {} }));
vi.mock('@/adapters/postgres/client', () => ({ getAppPostgresPool: () => mocks.pool }));
vi.mock('@/modules/iam', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveRequestActor: mocks.actor,
}));
vi.mock('@/modules/core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getOwnerPortalSettings: mocks.read,
  upsertPortalBranding: mocks.save,
}));
const actor = { tenantId: 'tenant-a', userId: 'actor-a', role: 'owner' };
const profile = {
  displayName: 'Barbería',
  slug: 'barberia',
  tagline: '',
  accentHex: '#7D6234',
  logoUrl: null,
  bookingPolicyText: 'Cancela con anticipación.',
  publicEnabled: true,
};
const req = (method: 'GET' | 'PUT', body?: unknown) =>
  new Request('https://example.test/api/v1/owner/settings', {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

beforeEach(() => {
  mocks.actor.mockReset().mockResolvedValue(actor);
  mocks.read.mockReset().mockResolvedValue(profile);
  mocks.save.mockReset().mockResolvedValue({ tenantId: actor.tenantId, publicEnabled: true });
});

afterEach(() => vi.unstubAllEnvs());

describe('Owner settings HTTP boundary (FR-015, SEC-001, SEC-004)', () => {
  it('does not open the legacy endpoint in private MVP', async () => {
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
    expect((await GET(req('GET'))).status).toBe(404);
    expect((await PUT(req('PUT', profile))).status).toBe(404);
    expect(mocks.actor).not.toHaveBeenCalled();
  });

  it('reads only through the verified actor and propagates authorization failures', async () => {
    expect((await GET(req('GET'))).status).toBe(200);
    expect(mocks.read).toHaveBeenCalledWith(mocks.pool, actor);
    mocks.actor.mockRejectedValueOnce(new AppError('UNAUTHORIZED'));
    expect((await GET(req('GET'))).status).toBe(401);
    mocks.read.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    expect((await GET(req('GET'))).status).toBe(403);
  });

  it('validates settings and ignores client-supplied tenant identities', async () => {
    expect((await PUT(req('PUT', { ...profile, tenantId: 'other-tenant' }))).status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith(
      mocks.pool,
      actor,
      expect.not.objectContaining({ tenantId: 'other-tenant' }),
      expect.anything(),
    );
    mocks.save.mockClear();
    expect((await PUT(req('PUT', { ...profile, publicEnabled: 'yes' }))).status).toBe(400);
    expect((await PUT(req('PUT'))).status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('rejects non-owner/API-key writes and propagates MFA or reauthentication requirements', async () => {
    mocks.actor.mockResolvedValueOnce({ ...actor, role: 'manager' });
    expect((await PUT(req('PUT', profile))).status).toBe(403);
    mocks.actor.mockResolvedValueOnce({ ...actor, apiKeyId: 'key' });
    expect((await PUT(req('PUT', profile))).status).toBe(403);
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.save.mockRejectedValueOnce(new AppError('REAUTH_REQUIRED'));
    expect((await PUT(req('PUT', profile))).status).toBe(403);
  });
});
