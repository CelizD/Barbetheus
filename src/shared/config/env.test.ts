import { afterEach, describe, expect, it } from 'vitest';
import { isFeatureEnabled, resolveFeatureFlags } from '@/shared/feature-flags';
import { getServerEnv, parsePublicEnv, parseServerEnv, resetEnvCacheForTesting } from './env';

describe('Environment validation and feature flags (DEPLOYMENT_GUIDE.md §2)', () => {
  afterEach(() => {
    resetEnvCacheForTesting();
  });

  it('parses local defaults and resolves feature flags', () => {
    const pub = parsePublicEnv({});
    expect(pub.NEXT_PUBLIC_APP_NAME).toBe('BARBETHEUS');
    expect(pub.NEXT_PUBLIC_DEFAULT_LOCALE).toBe('es');

    const srv = parseServerEnv({
      APP_ENV: 'local',
      FF_PUBLIC_BOOKING_PORTAL: 'true',
      FF_OFFLINE_SYNC: '0',
    });
    const flags = resolveFeatureFlags(srv);
    expect(isFeatureEnabled(flags, 'publicBookingPortal')).toBe(true);
    expect(isFeatureEnabled(flags, 'offlineSync')).toBe(false);
    expect(isFeatureEnabled(flags, 'advisoryAssistant')).toBe(false);
  });

  it('enforces required DATABASE_URL and custom TENANT_HASH_SALT in production (SEC-015)', () => {
    expect(() =>
      parseServerEnv({
        APP_ENV: 'production',
        TENANT_HASH_SALT: 'prod-unique-salt-value',
      }),
    ).toThrow(/DATABASE_URL/);

    expect(() =>
      parseServerEnv({
        APP_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@host:5432/db',
      }),
    ).toThrow(/TENANT_HASH_SALT/);

    const validProd = parseServerEnv({
      APP_ENV: 'production',
      DATABASE_URL: 'postgresql://user:pass@host:5432/db',
      TENANT_HASH_SALT: 'prod-unique-salt-value',
    });
    expect(validProd.APP_ENV).toBe('production');
  });

  it('caches getServerEnv until reset', () => {
    const first = getServerEnv();
    const second = getServerEnv();
    expect(first).toBe(second);
  });
});
