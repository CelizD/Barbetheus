import { Pool, type PoolConfig } from 'pg';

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
