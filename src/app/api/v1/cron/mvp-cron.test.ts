import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as dispatch } from './dispatch-outbox/route';
import { GET as billing } from './billing-lifecycle/route';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  webhooks: vi.fn(),
  billing: vi.fn(),
  whatsapp: vi.fn(),
  pool: vi.fn(),
}));

vi.mock('@/adapters/postgres/client', () => ({ getAppPostgresPool: mocks.pool }));
vi.mock('@/adapters/resend/client', () => ({ createResendMessagingAdapter: vi.fn() }));
vi.mock('@/adapters/whatsapp/client', () => ({ createWhatsAppCloudAdapter: mocks.whatsapp }));
vi.mock('@/modules/messaging', () => ({
  dispatchDueOutbox: mocks.dispatch,
  deliverDueWebhooks: mocks.webhooks,
}));
vi.mock('@/modules/core', () => ({
  runBillingLifecycle: mocks.billing,
  enqueueBillingReminders: vi.fn(),
  dispatchBillingNotifications: vi.fn(),
  purgeExpiredTenants: vi.fn(),
}));

const request = (path: string) =>
  new Request('http://localhost:3000/api/v1/cron/' + path, {
    headers: { authorization: 'Bearer synthetic-cron-secret' },
  });

describe('MVP-11 direct cron scope', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
    vi.stubEnv('CRON_SECRET', 'synthetic-cron-secret');
    vi.stubEnv('APP_ENV', 'local');
    const { resetEnvCacheForTesting } = await import('@/shared/config/env');
    resetEnvCacheForTesting();
    mocks.dispatch.mockResolvedValue({ claimed: 0 });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    const { resetEnvCacheForTesting } = await import('@/shared/config/env');
    resetEnvCacheForTesting();
  });

  it('uses the filtered transactional queue and never calls legacy providers', async () => {
    const response = await dispatch(request('dispatch-outbox'));
    expect(response.status).toBe(200);
    expect(mocks.dispatch).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ whatsapp: undefined }),
      expect.objectContaining({ mvpOnly: true }),
    );
    expect(mocks.whatsapp).not.toHaveBeenCalled();
    expect(mocks.webhooks).not.toHaveBeenCalled();
  });

  it('rejects billing lifecycle directly before database access', async () => {
    const response = await billing(request('billing-lifecycle'));
    expect(response.status).toBe(404);
    expect(mocks.pool).not.toHaveBeenCalled();
    expect(mocks.billing).not.toHaveBeenCalled();
  });
});
