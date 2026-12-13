import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';
import { ROLE_PERMISSION_TEMPLATES } from '@/modules/iam/domain/rbac';

const m = vi.hoisted(() => ({ actor: vi.fn(), query: vi.fn(), tx: vi.fn() }));
vi.mock('@/adapters/postgres/client', () => ({ getAppPostgresPool: () => ({}) }));
vi.mock('@/adapters/postgres/tenant-context', () => ({ withTenantTransaction: m.tx }));
vi.mock('@/modules/iam', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolveRequestActor: m.actor,
}));
const branch = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const actor = {
  tenantId: 'tenant-a',
  userId: 'actor-a',
  sessionId: 'session',
  branchId: branch,
  role: 'owner',
  permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
  mfaVerifiedAt: new Date(),
  reauthenticatedAt: new Date(),
};
const req = (section: string, id = branch) =>
  new Request(
    'https://app.test/api/v1/owner/operations?' + new URLSearchParams({ section, branchId: id }),
  );
beforeEach(() => {
  vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'legacy');
  m.actor.mockReset().mockResolvedValue(actor);
  m.query.mockReset().mockResolvedValue({ rowCount: 1, rows: [{ id: 'stored-record' }] });
  m.tx.mockReset().mockImplementation((_pool, _context, cb) => cb({ query: m.query }));
});
afterEach(() => vi.unstubAllEnvs());
describe('Owner operational read models', () => {
  it.each([
    ['pos', 'sessions', 'sales'],
    ['inventory', 'locations', null],
    ['commissions', 'calculations', 'batches'],
    ['messaging', 'templates', 'messages'],
  ])('reads %s in verified tenant context', async (section, primary, secondary) => {
    const res = await GET(req(section));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data[primary!]).toEqual([{ id: 'stored-record' }]);
    if (secondary) expect(body.data[secondary]).toEqual([{ id: 'stored-record' }]);
    expect(m.tx).toHaveBeenCalledWith(
      expect.anything(),
      { tenantId: actor.tenantId, userId: actor.userId },
      expect.anything(),
    );
    expect(m.query.mock.calls[0]?.[1]).toEqual([actor.tenantId, branch]);
  });
  it('rejects invalid and cross-branch requests before reading', async () => {
    expect((await GET(req('unknown'))).status).toBe(400);
    m.actor.mockResolvedValueOnce({
      ...actor,
      role: 'manager',
      permissions: new Set(ROLE_PERMISSION_TEMPLATES.manager),
    });
    expect((await GET(req('pos', other))).status).toBe(403);
    m.actor.mockResolvedValueOnce({ ...actor, apiKeyId: 'key' });
    expect((await GET(req('pos'))).status).toBe(403);
    expect(m.query).not.toHaveBeenCalled();
  });
  it('does not replace absent or inaccessible records with sample data', async () => {
    m.query.mockResolvedValueOnce({ rowCount: 0, rows: [] });
    expect((await GET(req('pos'))).status).toBe(404);
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
    expect((await GET(req('pos'))).status).toBe(404);
  });
});
