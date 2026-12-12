import type { Pool, PoolClient } from 'pg';
import type { BranchId, TenantId, UserId } from '@/shared/kernel/ids';

export interface VerifiedDbTenantContext {
  readonly tenantId: TenantId;
  readonly userId: UserId;
  readonly branchId?: BranchId;
}

/**
 * Executes a callback inside a PostgreSQL transaction bound to a verified tenant context.
 * Uses `SET LOCAL ROLE barbetheus_app` (NOBYPASSRLS) and transaction-local `set_config(..., true)`
 * so pooled connections NEVER retain tenant context after COMMIT or ROLLBACK (SEC-001, ADR-003).
 */
export async function withTenantTransaction<TResult>(
  pool: Pool,
  context: VerifiedDbTenantContext,
  work: (client: PoolClient) => Promise<TResult>,
): Promise<TResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE barbetheus_app');
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [context.tenantId]);
    await client.query(`SELECT set_config('app.current_user_id', $1, true)`, [context.userId]);

    // Branch scope is derived by PostgreSQL from the user's membership + staff credential,
    // NEVER from a client-supplied branch (SEC-001/SEC-002; migration 0022).
    const scopeRes = await client.query<{ scope: string }>(
      `SELECT iam.resolve_branch_scope($1::uuid, $2::uuid) AS scope`,
      [context.tenantId, context.userId],
    );
    const branchScope = scopeRes.rows[0]?.scope ?? 'none';
    await client.query(`SELECT set_config('app.branch_scope', $1, true)`, [branchScope]);

    const effectiveBranchId = isUuid(branchScope) ? branchScope : context.branchId;
    if (effectiveBranchId) {
      await client.query(`SELECT set_config('app.current_branch_id', $1, true)`, [
        effectiveBranchId,
      ]);
    }

    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await rollbackQuietly(client);
    throw error;
  } finally {
    client.release();
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/** A failed ROLLBACK must never mask the original error. */
async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch {
    // Connection is likely broken; pg discards it on release below.
  }
}

/**
 * Executes a transaction as `barbetheus_app` without setting any tenant context.
 * Used to verify deny-by-default RLS behavior (SEC-002).
 */
export async function withUnscopedAppTransaction<TResult>(
  pool: Pool,
  work: (client: PoolClient) => Promise<TResult>,
): Promise<TResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE barbetheus_app');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
