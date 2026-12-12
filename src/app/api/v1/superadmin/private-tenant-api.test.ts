import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTenantId, parseUserId } from '@/shared/kernel/ids';
import type * as IamModule from '@/modules/iam';
import { POST } from './tenants/route';

const fixture = vi.hoisted(() => ({
  resolve: vi.fn(),
  provision: vi.fn(),
  send: vi.fn(),
}));

vi.mock('@/adapters/postgres/client', () => ({ getAppPostgresPool: () => ({}) }));
vi.mock('@/adapters/resend/client', () => ({
  createResendMessagingAdapter: () => ({ sendEmail: fixture.send }),
}));
vi.mock('@/shared/config/env', () => ({
  getServerEnv: () => ({
    RESEND_API_KEY: 'test-mail-adapter',
    RESEND_FROM_EMAIL: 'sender@example.test',
    NEXT_PUBLIC_APP_URL: 'https://example.test',
  }),
}));
vi.mock('@/modules/iam', async (importOriginal) => {
  const real = await importOriginal<typeof IamModule>();
  return {
    ...real,
    resolveRequestActor: fixture.resolve,
    provisionPrivateTenant: fixture.provision,
  };
});

const userId = parseUserId('11111111-1111-4111-8111-111111111111');
const actor: IamModule.VerifiedActorContext = {
  userId,
  tenantId: parseTenantId('22222222-2222-4222-8222-222222222222'),
  sessionId: 'session',
  role: 'volantius_support',
  permissions: new Set(),
  mfaVerifiedAt: new Date(),
  reauthenticatedAt: new Date(),
};

function request() {
  return new Request('https://example.test/api/v1/superadmin/tenants', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create',
      businessName: 'Private studio',
      slug: 'private-studio',
      ownerName: 'Test Owner',
      ownerEmail: 'owner@example.test',
      branchName: 'Principal',
      branchCode: 'principal',
      validUntil: '2030-01-01T00:00:00Z',
    }),
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('MVP-02 private tenant API', () => {
  it('denies the public and owner paths before provisioning', async () => {
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'legacy');
    expect((await POST(request())).status).toBe(404);
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
    vi.stubEnv('BARBETHEUS_PLATFORM_ADMIN_USER_IDS', userId);
    fixture.resolve.mockResolvedValue({ ...actor, role: 'owner' });
    expect((await POST(request())).status).toBe(403);
    expect(fixture.provision).not.toHaveBeenCalled();
    expect(fixture.send).not.toHaveBeenCalled();
  });

  it.each(['sent', 'retryable_error'])(
    'reports delivery %s without exposing the token',
    async (outcome) => {
      vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
      vi.stubEnv('BARBETHEUS_PLATFORM_ADMIN_USER_IDS', userId);
      fixture.resolve.mockResolvedValue(actor);
      fixture.provision.mockResolvedValue({
        tenantId: 'tenant',
        slug: 'private-studio',
        ownerUserId: 'owner',
        branchId: 'branch',
        validUntil: '2030-01-01T00:00:00Z',
        invitation: {
          email: 'owner@example.test',
          token: 'private-token-not-in-response',
          tokenHash: 'hash',
        },
      });
      fixture.send.mockResolvedValue({ outcome });
      const response = await POST(request());
      expect(response.status).toBe(201);
      const payload = await response.text();
      expect(payload).not.toContain('private-token-not-in-response');
      expect(payload).not.toContain('owner@example.test');
      expect(JSON.parse(payload).data.delivery).toBe(outcome === 'sent' ? 'sent' : 'failed');
      expect(fixture.send).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'owner@example.test',
          textBody: expect.stringContaining('#token=private-token-not-in-response&email='),
        }),
      );
    },
  );
});
