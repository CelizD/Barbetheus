import { AppError } from '@/shared/http/errors';
import type { AdapterHealthCheck, HealthProbe } from '../contracts';

export interface SupabaseAdapterConfig {
  readonly url?: string | undefined;
  readonly anonKey?: string | undefined;
  readonly pooledDatabaseUrl?: string | undefined;
  readonly directDatabaseUrl?: string | undefined;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface VerifiedSupabaseUser {
  readonly id: string;
  readonly email: string | null;
  readonly mfaLevel: 'aal1' | 'aal2' | 'unknown';
}

export interface SupabaseAdapter extends HealthProbe {
  verifyAccessToken(accessToken: string): Promise<VerifiedSupabaseUser>;
  getConnectionUrls(): {
    readonly runtimePooledUrl: string;
    readonly migrationDirectUrl: string;
  };
}

/**
 * Production Supabase adapter encapsulating GoTrue JWT verification and
 * serverless pooled vs direct migration connection routing (DEPLOYMENT_GUIDE.md §2, §6).
 */
export function createSupabaseAdapter(config: SupabaseAdapterConfig): SupabaseAdapter {
  const fetcher = config.fetchImpl ?? fetch;
  const timeoutMs = config.timeoutMs ?? 5_000;
  const baseUrl = config.url?.replace(/\/+$/, '');

  return {
    async checkHealth(): Promise<AdapterHealthCheck> {
      const configured = Boolean(baseUrl && config.anonKey && config.pooledDatabaseUrl);
      return {
        adapter: 'postgres',
        state: configured ? 'ready' : 'unconfigured',
        authority: true,
        detail: configured
          ? 'Supabase URL, anon key, and pooled DATABASE_URL configured.'
          : 'Supabase production variables not fully configured.',
      };
    },

    getConnectionUrls() {
      if (!config.pooledDatabaseUrl) {
        throw new AppError('SERVICE_UNAVAILABLE', {
          details: [{ issue: 'DATABASE_URL (pooled) is not configured.' }],
        });
      }
      return {
        runtimePooledUrl: config.pooledDatabaseUrl,
        migrationDirectUrl: config.directDatabaseUrl ?? config.pooledDatabaseUrl,
      };
    },

    async verifyAccessToken(accessToken: string): Promise<VerifiedSupabaseUser> {
      if (!baseUrl || !config.anonKey) {
        throw new AppError('SERVICE_UNAVAILABLE', {
          details: [{ issue: 'Supabase Auth adapter is not configured.' }],
        });
      }

      const res = await fetcher(`${baseUrl}/auth/v1/user`, {
        method: 'GET',
        headers: {
          apikey: config.anonKey,
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.status === 401 || res.status === 403) {
        throw new AppError('UNAUTHORIZED');
      }
      if (!res.ok) {
        throw new AppError('SERVICE_UNAVAILABLE', {
          details: [{ issue: `Supabase Auth returned HTTP ${res.status}.` }],
        });
      }

      const data = (await res.json()) as {
        id?: string;
        email?: string | null;
        aal?: string;
      };
      if (!data.id) {
        throw new AppError('UNAUTHORIZED');
      }

      return {
        id: data.id,
        email: data.email ?? null,
        mfaLevel: data.aal === 'aal2' ? 'aal2' : data.aal === 'aal1' ? 'aal1' : 'unknown',
      };
    },
  };
}
