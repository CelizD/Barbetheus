import { z } from 'zod';

const AppEnvEnum = z.enum(['local', 'preview', 'staging', 'production']);
const LogLevelEnum = z.enum(['debug', 'info', 'warn', 'error']);
const LocaleEnum = z.enum(['es', 'en']);

const BooleanFlagSchema = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((value) => value === 'true' || value === '1');

export const publicEnvSchema = z.object({
  NEXT_PUBLIC_APP_NAME: z.string().min(1).default('BARBETHEUS'),
  NEXT_PUBLIC_APP_URL: z.string().url().default('http://localhost:3000'),
  NEXT_PUBLIC_DEFAULT_LOCALE: LocaleEnum.default('es'),
  NEXT_PUBLIC_SUPABASE_URL: z.string().url().optional(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1).optional(),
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
  });
}

export function parseServerEnv(
  source: Record<string, string | undefined> = process.env,
): ServerEnv {
  const parsed = serverEnvSchema.parse({
    ...source,
    NEXT_PUBLIC_SUPABASE_URL: source.NEXT_PUBLIC_SUPABASE_URL || undefined,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: source.NEXT_PUBLIC_SUPABASE_ANON_KEY || undefined,
    DATABASE_URL: source.DATABASE_URL || undefined,
    DIRECT_DATABASE_URL: source.DIRECT_DATABASE_URL || undefined,
    SUPABASE_SERVICE_ROLE_KEY: source.SUPABASE_SERVICE_ROLE_KEY || undefined,
    REDIS_URL: source.REDIS_URL || undefined,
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
  }

  return parsed;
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
