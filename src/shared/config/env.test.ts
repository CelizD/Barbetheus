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

  it('requires explicit operational configuration for production MVP only', () => {
    const mvp = {
      APP_ENV: 'production',
      BARBETHEUS_PRODUCT_PROFILE: 'mvp',
      DATABASE_URL: 'postgresql://user:pass@host:5432/db',
      TENANT_HASH_SALT: 'prod-unique-salt-value',
      NEXT_PUBLIC_APP_URL: 'https://barber.example.test',
      RESEND_API_KEY: 'synthetic-provider-token',
      RESEND_FROM_EMAIL: 'test@example.test',
      MFA_ENCRYPTION_KEY: 'synthetic-encryption-value',
      CRON_SECRET: 'synthetic-cron-value',
      BARBETHEUS_PLATFORM_ADMIN_USER_IDS: '9f5c451e-4681-4e64-ad81-9cb3cd5d7dd4',
      FF_PUBLIC_BOOKING_PORTAL: 'true',
    };
    expect(parseServerEnv(mvp).APP_ENV).toBe('production');
    expect(() => parseServerEnv({ ...mvp, CRON_SECRET: 'change-me-cron-secret' })).toThrow(
      /CRON_SECRET/,
    );
    for (const key of [
      'RESEND_API_KEY',
      'RESEND_FROM_EMAIL',
      'MFA_ENCRYPTION_KEY',
      'CRON_SECRET',
      'BARBETHEUS_PLATFORM_ADMIN_USER_IDS',
    ]) {
      expect(() => parseServerEnv({ ...mvp, [key]: undefined })).toThrow(key);
    }
    expect(() =>
      parseServerEnv({ ...mvp, NEXT_PUBLIC_APP_URL: 'http://barber.example.test' }),
    ).toThrow(/HTTPS/);
    expect(() => parseServerEnv({ ...mvp, TENANT_PURGE_ENABLED: 'true' })).toThrow(/purge/);
    expect(() => parseServerEnv({ ...mvp, FF_PUBLIC_BOOKING_PORTAL: 'false' })).toThrow(
      /public booking/,
    );
  });

  it('caches getServerEnv until reset', () => {
    const first = getServerEnv();
    const second = getServerEnv();
    expect(first).toBe(second);
  });
});
