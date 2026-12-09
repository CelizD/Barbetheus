import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';

const connectionString =
  process.env.DIRECT_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

const migrationsDir = path.resolve(process.cwd(), 'db/migrations');

async function main() {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 5_000 });
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    const files = readdirSync(migrationsDir)
      .filter((file) => /^\d{4}_[a-z0-9_]+\.sql$/.test(file))
      .sort((a, b) => a.localeCompare(b));

    const existingResult = await pool.query(
      'SELECT version, checksum FROM public.schema_migrations',
    );
    const existing = new Map(existingResult.rows.map((row) => [row.version, row.checksum]));

    let appliedCount = 0;
    for (const file of files) {
      const sql = readFileSync(path.join(migrationsDir, file), 'utf8');
      const checksum = createHash('sha256').update(sql, 'utf8').digest('hex');
      const recorded = existing.get(file);

      if (recorded !== undefined) {
        if (recorded !== checksum) {
          throw new Error(`Checksum mismatch for already-applied migration: ${file}`);
        }
        continue;
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query(
          'INSERT INTO public.schema_migrations (version, checksum) VALUES ($1, $2)',
          [file, checksum],
        );
        await client.query('COMMIT');
        console.info(`Applied migration: ${file}`);
        appliedCount += 1;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }

    console.info(`Database migrations complete (${appliedCount} applied, ${files.length} total).`);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error('Migration failed:', error);
  process.exit(1);
});
