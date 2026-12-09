import { Pool, type PoolConfig } from 'pg';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';

export function createPostgresPool(connectionString: string, overrides?: PoolConfig): Pool {
  if (!connectionString || connectionString.trim().length === 0) {
    throw new Error('PostgreSQL connection string must not be empty.');
  }

  return new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    ...overrides,
  });
}

export async function pingPostgres(pool: Pool): Promise<boolean> {
  const result = await pool.query<{ ok: number }>('SELECT 1 AS ok');
  return result.rows[0]?.ok === 1;
}

let sharedPool: Pool | null = null;

export function getAppPostgresPool(): Pool {
  if (!sharedPool) {
    const env = getServerEnv();
    if (!env.DATABASE_URL) {
      throw new AppError('SERVICE_UNAVAILABLE');
    }
    sharedPool = createPostgresPool(env.DATABASE_URL);
  }
  return sharedPool;
}

export async function closeAppPostgresPool(): Promise<void> {
  if (sharedPool) {
    const current = sharedPool;
    sharedPool = null;
    await current.end();
  }
}
