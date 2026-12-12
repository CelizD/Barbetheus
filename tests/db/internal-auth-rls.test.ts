import { readFileSync } from 'node:fs';
import { createPostgresPool } from '@/adapters/postgres/client';
import { describe, it } from 'vitest';

const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)('0042 internal auth RLS', () => {
  it('isolates actors and tenants and retains only the internal throttle API', async () => {
    const pool = createPostgresPool(databaseUrl!);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const sql = readFileSync(
        new URL('./fixtures/internal-auth-rls.sql', import.meta.url),
        'utf8',
      );
      await client.query(sql);
    } finally {
      await client.query('ROLLBACK');
      client.release();
      await pool.end();
    }
  });
});
