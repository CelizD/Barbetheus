import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AppError } from '@/shared/http/errors';
import { getGrowthDashboard, mutateGrowth } from '@/modules/crm/application/growth-service';
import type * as GrowthModule from '@/modules/crm/application/growth-service';
import { resolveRequestActor } from '@/modules/iam';
import { GET, POST } from './route';
vi.mock('@/adapters/postgres/client', () => ({ getAppPostgresPool: vi.fn(() => ({})) }));
vi.mock('@/modules/iam', () => ({ resolveRequestActor: vi.fn() }));
vi.mock('@/modules/crm/application/growth-service', async (importOriginal) => {
  const original = await importOriginal<typeof GrowthModule>();
  return { ...original, getGrowthDashboard: vi.fn(), mutateGrowth: vi.fn() };
});
const branchId = randomUUID();
const request = (body?: unknown) =>
  new Request('https://example.test/api/v1/owner/growth', {
    ...(body === undefined
      ? {}
      : {
          method: 'POST',
          body: JSON.stringify(body),
          headers: { 'content-type': 'application/json' },
        }),
  });
describe('Owner growth API contracts', () => {
  beforeEach(() => vi.clearAllMocks());
  it('uses verified actor and optional branch, returns a uniform envelope', async () => {
    vi.mocked(getGrowthDashboard).mockResolvedValueOnce(
      {} as Awaited<ReturnType<typeof getGrowthDashboard>>,
    );
    expect((await GET(request())).status).toBe(200);
    expect(getGrowthDashboard).toHaveBeenCalledWith({}, undefined, undefined, '');
    vi.mocked(getGrowthDashboard).mockResolvedValueOnce(
      {} as Awaited<ReturnType<typeof getGrowthDashboard>>,
    );
    expect(
      (await GET(new Request('https://example.test/api/v1/owner/growth?branchId=' + branchId)))
        .status,
    ).toBe(200);
    expect(getGrowthDashboard).toHaveBeenLastCalledWith({}, undefined, branchId, '');
    expect(
      (await GET(new Request('https://example.test/api/v1/owner/growth?branchId=invalid'))).status,
    ).toBe(400);
  });
  it('uses POST for customer search and validates all write fields', async () => {
    vi.mocked(getGrowthDashboard).mockResolvedValueOnce(
      {} as Awaited<ReturnType<typeof getGrowthDashboard>>,
    );
    expect((await POST(request({ query: 'Synthetic client', branchId }))).status).toBe(200);
    expect(getGrowthDashboard).toHaveBeenCalledWith({}, undefined, branchId, 'Synthetic client');
    expect(
      (await POST(request({ branchId, operation: { action: 'earn', appointmentId: 'invalid' } })))
        .status,
    ).toBe(400);
    expect(
      (
        await POST(
          request({
            branchId,
            operation: {
              action: 'membership-offer',
              name: 'Synthetic',
              credits: 1,
              priceMinor: 1.5,
            },
          }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await POST(
          new Request('https://example.test/api/v1/owner/growth', {
            method: 'POST',
            body: 'invalid',
          }),
        )
      ).status,
    ).toBe(400);
    vi.mocked(mutateGrowth).mockResolvedValueOnce({ saved: true });
    const operation = { action: 'earn', appointmentId: randomUUID() };
    expect((await POST(request({ branchId, operation }))).status).toBe(200);
    expect(mutateGrowth).toHaveBeenCalledWith(
      {},
      undefined,
      branchId,
      operation,
      expect.any(String),
    );
  });
  it('propagates forbidden, conflict and unavailable responses', async () => {
    vi.mocked(resolveRequestActor).mockRejectedValueOnce(new AppError('FORBIDDEN'));
    expect((await GET(request())).status).toBe(403);
    vi.mocked(getGrowthDashboard).mockRejectedValueOnce(new AppError('SERVICE_UNAVAILABLE'));
    expect((await GET(request())).status).toBe(503);
    vi.mocked(mutateGrowth).mockRejectedValueOnce(new AppError('CONFLICT'));
    expect(
      (
        await POST(
          request({ branchId, operation: { action: 'archive-offer', offerId: randomUUID() } }),
        )
      ).status,
    ).toBe(409);
  });
});
