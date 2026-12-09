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
    if (context.branchId) {
      await client.query(`SELECT set_config('app.current_branch_id', $1, true)`, [
        context.branchId,
      ]);
    }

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
