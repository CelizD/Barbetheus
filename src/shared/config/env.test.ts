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
        MFA_ENCRYPTION_KEY: 'k'.repeat(40),
      }),
    ).toThrow(/DATABASE_URL/);

    expect(() =>
      parseServerEnv({
        APP_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@host:5432/db',
        MFA_ENCRYPTION_KEY: 'k'.repeat(40),
      }),
    ).toThrow(/TENANT_HASH_SALT/);

    // SEC-005: TOTP secrets cannot be stored without an encryption key outside local/preview.
    for (const appEnv of ['staging', 'production'] as const) {
      expect(() =>
        parseServerEnv({
          APP_ENV: appEnv,
          DATABASE_URL: 'postgresql://user:pass@host:5432/db',
          TENANT_HASH_SALT: 'prod-unique-salt-value',
        }),
      ).toThrow(/MFA_ENCRYPTION_KEY/);
    }
    expect(() => parseServerEnv({ APP_ENV: 'staging', MFA_ENCRYPTION_KEY: 'too-short' })).toThrow();

    const validProd = parseServerEnv({
      APP_ENV: 'production',
      DATABASE_URL: 'postgresql://user:pass@host:5432/db',
      TENANT_HASH_SALT: 'prod-unique-salt-value',
      MFA_ENCRYPTION_KEY: 'k'.repeat(40),
    });
    expect(validProd.APP_ENV).toBe('production');
  });

  it('caches getServerEnv until reset', () => {
    const first = getServerEnv();
    const second = getServerEnv();
    expect(first).toBe(second);
  });
});
