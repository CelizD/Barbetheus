import { describe, expect, it } from 'vitest';
import { isMvpRouteAvailable, resolveProductProfile } from './product-profile';

describe('MVP product profile (MVP-01, ADR-0015)', () => {
  it('requires explicit activation and rejects invalid profile values', () => {
    expect(resolveProductProfile(undefined)).toBe('legacy');
    expect(resolveProductProfile('legacy')).toBe('legacy');
    expect(resolveProductProfile('mvp')).toBe('mvp');
    expect(() => resolveProductProfile('typo')).toThrow(/legacy or mvp/);
  });

  it.each([
    '/login',
    '/admin',
    '/barber',
    '/reception',
    '/superadmin',
    '/book/my-barber',
    '/api/v1/iam/login',
    '/api/v1/iam/recovery',
    '/api/v1/staff',
    '/api/v1/services',
    '/api/v1/appointments/a/cancel',
    '/api/v1/customers/a/anonymize',
    '/api/v1/mvp/customers/search',
    '/api/v1/mvp/customers/a/notes',
    '/api/v1/mvp/cash',
    '/api/v1/mvp/cash/checkout',
    '/api/v1/mvp/commissions',
    '/api/v1/mvp/reports',
    '/api/v1/public/my-barber/catalog',
    '/api/v1/superadmin/tenants',
    '/api/v1/superadmin/audit',
    '/api/v1/cron/dispatch-outbox',
  ])('keeps core and safety routes available: %s', (path) => {
    expect(isMvpRouteAvailable(path, 'GET')).toBe(true);
  });

  it.each([
    '/onboarding',
    '/onboarding/',
    '/marketplace',
    '/tv/my-barber',
    '/kiosk/my-barber',
    '/billing',
    '/book/my-barber/client',
    '/api/v1/onboarding',
    '/api/v1/superadmin/support-grants',
    '/api/v1/superadmin/impersonate',
    '/api/v1/inventory',
    '/api/v1/assistant/query',
    '/api/v1/chat/messages',
    '/api/v1/client-memberships',
    '/api/v1/marketing/campaigns',
    '/api/v1/gift-cards',
    '/api/v1/developer/api-keys',
    '/api/v1/public/marketplace',
    '/api/v1/public/whatsapp-bot',
    '/api/v1/bookings/deposit-policy',
    '/api/v1/sales/a/fiscal-invoice',
    '/api/v1/sales/a/refunds',
    '/api/v1/sales',
    '/api/v1/cash-sessions',
    '/api/v1/commission-calculations',
    '/api/v1/customers/a/loyalty',
    '/api/v1/customers',
    '/api/v1/reports',
    '/api/v1/appointments/blocks',
    '/api/v1/cron/billing-lifecycle',
    '/api/v1/sync/push',
    '/api/v1/unknown-future-endpoint',
  ])('rejects deferred and unreviewed routes: %s', (path) => {
    expect(isMvpRouteAvailable(path, 'POST')).toBe(false);
    expect(isMvpRouteAvailable(path, 'GET')).toBe(false);
  });

  it('allows only reviewed growth methods', () => {
    expect(isMvpRouteAvailable('/api/v1/owner/growth', 'GET')).toBe(true);
    expect(isMvpRouteAvailable('/api/v1/owner/growth', 'POST')).toBe(true);
    expect(isMvpRouteAvailable('/api/v1/owner/growth', 'DELETE')).toBe(false);
  });

  it('disallows legacy contract mutations and preserves read access', () => {
    expect(isMvpRouteAvailable('/api/v1/subscriptions', 'GET')).toBe(true);
    expect(isMvpRouteAvailable('/api/v1/subscriptions', 'PUT')).toBe(false);
    expect(isMvpRouteAvailable('/api/v1/subscriptions/check', 'POST')).toBe(false);
  });

  it('allows reading the existing location but blocks creating another', () => {
    expect(isMvpRouteAvailable('/api/v1/branches', 'GET')).toBe(true);
    expect(isMvpRouteAvailable('/api/v1/branches', 'HEAD')).toBe(true);
    expect(isMvpRouteAvailable('/api/v1/branches', 'POST')).toBe(false);
    expect(isMvpRouteAvailable('/api/v1/mvp/reports', 'POST')).toBe(false);
    expect(isMvpRouteAvailable('/api/v1/superadmin/audit', 'POST')).toBe(false);
  });
});
