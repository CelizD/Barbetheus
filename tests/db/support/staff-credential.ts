import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

/**
 * Registers the staff credential that pins a branch-scoped role (manager, receptionist,
 * barber) to ONE branch. PostgreSQL derives the RLS branch scope from this row
 * (migration 0022), so fixtures for branch-scoped actors must create it.
 */
export async function insertStaffCredential(
  pool: Pool,
  params: {
    readonly tenantId: string;
    readonly userId: string;
    readonly branchId: string | null;
    readonly roleCode: 'owner' | 'manager' | 'receptionist' | 'barber';
    readonly email?: string;
  },
): Promise<void> {
  await pool.query(
    `INSERT INTO iam.staff_credentials (tenant_id, user_id, branch_id, email, password_hash, role_code)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      params.tenantId,
      params.userId,
      params.branchId,
      params.email ?? `fixture-${randomUUID()}@barbetheus.test`,
      `scrypt$${'0'.repeat(32)}$${'0'.repeat(64)}`,
      params.roleCode,
    ],
  );
}
