import type { Pool } from 'pg';

/** Minimal tenant + staff credential with a REAL password hash (for login/lockout tests). */
export async function insertStaffWithPassword(
  pool: Pool,
  p: { tenantId: string; userId: string; email: string; passwordHash: string },
): Promise<void> {
  await pool.query(`INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'Abuse Test')`, [
    p.tenantId,
    `abuse-${p.tenantId.slice(0, 8)}`,
  ]);
  await pool.query(`INSERT INTO iam.users_profile (id, display_name) VALUES ($1, 'Abuse Owner')`, [
    p.userId,
  ]);
  await pool.query(
    `INSERT INTO iam.staff_credentials (tenant_id, user_id, branch_id, email, password_hash, role_code)
     VALUES ($1, $2, NULL, $3, $4, 'owner')`,
    [p.tenantId, p.userId, p.email, p.passwordHash],
  );
}
