import type { ServerEnv } from '@/shared/config/env';

export type FeatureFlagName = 'publicBookingPortal' | 'offlineSync' | 'advisoryAssistant';

export type FeatureFlags = Readonly<Record<FeatureFlagName, boolean>>;

export function resolveFeatureFlags(env: ServerEnv): FeatureFlags {
  return Object.freeze({
    publicBookingPortal: env.FF_PUBLIC_BOOKING_PORTAL,
    offlineSync: env.FF_OFFLINE_SYNC,
    advisoryAssistant: env.FF_ADVISORY_ASSISTANT,
  });
}

export function isFeatureEnabled(flags: FeatureFlags, name: FeatureFlagName): boolean {
  return flags[name];
}
