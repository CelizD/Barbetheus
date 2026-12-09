import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';

export interface MigrationRunResult {
  readonly applied: readonly string[];
  readonly skipped: readonly string[];
}

export function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Runs immutable numbered SQL migrations in lexical order and validates SHA-256 checksums
 * of previously applied migrations (AGENTS.md §8, DATABASE_ARCHITECTURE.md §9).
 */
export async function runMigrations(
  pool: Pool,
  migrationsDir = path.resolve(process.cwd(), 'db/migrations'),
): Promise<MigrationRunResult> {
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

  const existingResult = await pool.query<{ version: string; checksum: string }>(
    'SELECT version, checksum FROM public.schema_migrations',
  );
  const existing = new Map(existingResult.rows.map((row) => [row.version, row.checksum]));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    const sql = readFileSync(path.join(migrationsDir, file), 'utf8');
    const checksum = sha256Hex(sql);
    const recordedChecksum = existing.get(file);

    if (recordedChecksum !== undefined) {
      if (recordedChecksum !== checksum) {
        throw new Error(
          `Immutable migration checksum mismatch for ${file}. Published migrations must never be modified (AGENTS.md §8).`,
        );
      }
      skipped.push(file);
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
      applied.push(file);
    } catch (error) {
      await client.query('ROLLBACK');
      throw new Error(
        `Migration ${file} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      client.release();
    }
  }

  return { applied, skipped };
}
