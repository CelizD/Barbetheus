import { z } from 'zod';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';

const AppEnvEnum = z.enum(['local', 'preview', 'staging', 'production']);
const LogLevelEnum = z.enum(['debug', 'info', 'warn', 'error']);
const LocaleEnum = z.enum(['es', 'en']);
const DEFAULT_LOCAL_APP_URL = 'http://localhost:3000';

const BooleanFlagSchema = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((value) => value === 'true' || value === '1');

export const publicEnvSchema = z.object({
  NEXT_PUBLIC_APP_NAME: z.string().min(1).default('BARBETHEUS'),
  NEXT_PUBLIC_APP_URL: z.string().url().default(DEFAULT_LOCAL_APP_URL),
  NEXT_PUBLIC_DEFAULT_LOCALE: LocaleEnum.default('es'),
  NEXT_PUBLIC_SUPABASE_URL: z.string().url().optional(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1).optional(),
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: z.string().min(16).optional(),
});

export const serverEnvSchema = publicEnvSchema.extend({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ENV: AppEnvEnum.default('local'),
  APP_RELEASE: z.string().min(1).default('0.1.0-local'),
  LOG_LEVEL: LogLevelEnum.default('info'),
  TENANT_HASH_SALT: z.string().min(8).default('barbetheus-local-dev-salt'),
  DATABASE_URL: z.string().min(1).optional(),
  DIRECT_DATABASE_URL: z.string().min(1).optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  REDIS_URL: z.string().min(1).optional(),
  STRIPE_SECRET_KEY: z.string().min(1).optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
  STRIPE_CONNECT_SECRET_KEY: z.string().min(1).optional(),
  STRIPE_CONNECT_WEBHOOK_SECRET: z.string().min(1).optional(),
  FF_STRIPE_DEPOSIT_CHECKOUT: BooleanFlagSchema,
  FF_WHATSAPP_BOOKING_AUTOMATION: BooleanFlagSchema,
  TENANT_PURGE_ENABLED: z.enum(['true', 'false']).default('false'),
  STRIPE_PRICE_STARTER: z.string().min(1).optional(),
  STRIPE_PRICE_GROWTH: z.string().min(1).optional(),
  STRIPE_PRICE_ENTERPRISE: z.string().min(1).optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  RESEND_FROM_EMAIL: z.string().email().optional(),
  WHATSAPP_ACCESS_TOKEN: z.string().min(1).optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().min(1).optional(),
  VAPID_PRIVATE_KEY: z.string().min(16).optional(),
  VAPID_SUBJECT: z.string().min(5).optional(),
  CRON_SECRET: z.string().min(8).optional(),
  WEBHOOK_SIGNING_SECRET: z.string().min(8).optional(),
  MFA_ENCRYPTION_KEY: z.string().min(16).optional(),
  FF_PUBLIC_BOOKING_PORTAL: BooleanFlagSchema,
  FF_OFFLINE_SYNC: BooleanFlagSchema,
  FF_ADVISORY_ASSISTANT: BooleanFlagSchema,
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;
export type ServerEnv = z.infer<typeof serverEnvSchema>;
export type AppEnv = z.infer<typeof AppEnvEnum>;
export type LogLevel = z.infer<typeof LogLevelEnum>;

export function parsePublicEnv(
  source: Record<string, string | undefined> = process.env,
): PublicEnv {
  return publicEnvSchema.parse({
    NEXT_PUBLIC_APP_NAME: source.NEXT_PUBLIC_APP_NAME,
    NEXT_PUBLIC_APP_URL: source.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_DEFAULT_LOCALE: source.NEXT_PUBLIC_DEFAULT_LOCALE,
    NEXT_PUBLIC_SUPABASE_URL: source.NEXT_PUBLIC_SUPABASE_URL || undefined,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: source.NEXT_PUBLIC_SUPABASE_ANON_KEY || undefined,
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: source.NEXT_PUBLIC_VAPID_PUBLIC_KEY || undefined,
  });
}

export function parseServerEnv(
  source: Record<string, string | undefined> = process.env,
): ServerEnv {
  const parsed = serverEnvSchema.parse({
    ...source,
    NEXT_PUBLIC_APP_URL: resolveServerAppUrl(source),
    NEXT_PUBLIC_SUPABASE_URL: source.NEXT_PUBLIC_SUPABASE_URL || undefined,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: source.NEXT_PUBLIC_SUPABASE_ANON_KEY || undefined,
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: source.NEXT_PUBLIC_VAPID_PUBLIC_KEY || undefined,
    DATABASE_URL: source.DATABASE_URL || undefined,
    DIRECT_DATABASE_URL: source.DIRECT_DATABASE_URL || undefined,
    SUPABASE_SERVICE_ROLE_KEY: source.SUPABASE_SERVICE_ROLE_KEY || undefined,
    REDIS_URL: source.REDIS_URL || undefined,
    STRIPE_SECRET_KEY: source.STRIPE_SECRET_KEY || undefined,
    STRIPE_WEBHOOK_SECRET: source.STRIPE_WEBHOOK_SECRET || undefined,
    STRIPE_CONNECT_SECRET_KEY: source.STRIPE_CONNECT_SECRET_KEY || undefined,
    STRIPE_CONNECT_WEBHOOK_SECRET: source.STRIPE_CONNECT_WEBHOOK_SECRET || undefined,
    TENANT_PURGE_ENABLED: source.TENANT_PURGE_ENABLED || undefined,
    STRIPE_PRICE_STARTER: source.STRIPE_PRICE_STARTER || undefined,
    STRIPE_PRICE_GROWTH: source.STRIPE_PRICE_GROWTH || undefined,
    STRIPE_PRICE_ENTERPRISE: source.STRIPE_PRICE_ENTERPRISE || undefined,
    RESEND_API_KEY: source.RESEND_API_KEY || undefined,
    RESEND_FROM_EMAIL: source.RESEND_FROM_EMAIL || undefined,
    WHATSAPP_ACCESS_TOKEN: source.WHATSAPP_ACCESS_TOKEN || undefined,
    WHATSAPP_PHONE_NUMBER_ID: source.WHATSAPP_PHONE_NUMBER_ID || undefined,
    VAPID_PRIVATE_KEY: source.VAPID_PRIVATE_KEY || undefined,
    VAPID_SUBJECT: source.VAPID_SUBJECT || undefined,
    CRON_SECRET: source.CRON_SECRET || undefined,
    WEBHOOK_SIGNING_SECRET: source.WEBHOOK_SIGNING_SECRET || undefined,
    MFA_ENCRYPTION_KEY: source.MFA_ENCRYPTION_KEY || undefined,
  });

  if (parsed.APP_ENV === 'production') {
    if (!parsed.DATABASE_URL) {
      throw new Error(
        'DATABASE_URL is required in production environment (DEPLOYMENT_GUIDE.md §2).',
      );
    }
    if (parsed.TENANT_HASH_SALT === 'barbetheus-local-dev-salt') {
      throw new Error('TENANT_HASH_SALT must be customized in production environment (SEC-015).');
    }
    if (resolveProductProfile(source.BARBETHEUS_PRODUCT_PROFILE) === 'mvp') {
      const url = new URL(parsed.NEXT_PUBLIC_APP_URL);
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash
      ) {
        throw new Error('Production MVP requires an HTTPS NEXT_PUBLIC_APP_URL origin.');
      }
      for (const key of [
        'RESEND_API_KEY',
        'RESEND_FROM_EMAIL',
        'MFA_ENCRYPTION_KEY',
        'CRON_SECRET',
      ] as const) {
        if (!parsed[key]) throw new Error(`Production MVP requires ${key}.`);
      }
      for (const key of [
        'TENANT_HASH_SALT',
        'MFA_ENCRYPTION_KEY',
        'CRON_SECRET',
        'RESEND_API_KEY',
      ] as const) {
        if (parsed[key]?.startsWith('change-me')) {
          throw new Error(`Production MVP requires a non-placeholder ${key}.`);
        }
      }
      const ids = (source.BARBETHEUS_PLATFORM_ADMIN_USER_IDS ?? '')
        .split(',')
        .map((id) => id.trim());
      if (!ids.every((id) => z.string().uuid().safeParse(id).success)) {
        throw new Error('Production MVP requires valid BARBETHEUS_PLATFORM_ADMIN_USER_IDS.');
      }
      if (!parsed.FF_PUBLIC_BOOKING_PORTAL || parsed.TENANT_PURGE_ENABLED === 'true') {
        throw new Error(
          'Production MVP requires public booking and prohibits automatic tenant purge.',
        );
      }
    }
  }

  return parsed;
}

/** Explicit canonical origins win. Only trusted Vercel production metadata may replace
 * a missing URL or the development placeholder; never derive an origin from a request.
 */
function resolveServerAppUrl(source: Record<string, string | undefined>): string | undefined {
  const configured = source.NEXT_PUBLIC_APP_URL?.trim() || undefined;
  if (configured && configured.replace(/\/$/, '') !== DEFAULT_LOCAL_APP_URL) return configured;
  if (source.VERCEL === '1' && source.VERCEL_ENV === 'production') {
    const host = source.VERCEL_PROJECT_PRODUCTION_URL;
    // Vercel documents this as a hostname, not a URL; reject paths, credentials and ports.
    if (host && /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i.test(host)) {
      return `https://${host.toLowerCase()}`;
    }
  }
  return configured;
}

let cachedServerEnv: ServerEnv | null = null;

export function getServerEnv(): ServerEnv {
  if (!cachedServerEnv) {
    cachedServerEnv = parseServerEnv(process.env);
  }
  return cachedServerEnv;
}

export function resetEnvCacheForTesting(): void {
  cachedServerEnv = null;
}
