import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

/**
 * Test fixture: a published service with one active version enabled for `branchId`.
 * Returns the version id that POS lines must reference (BR-030: prices come from the catalog).
 */
export async function insertCatalogService(
  pool: Pool,
  params: {
    readonly tenantId: string;
    readonly branchId: string;
    readonly name: string;
    readonly priceMinor: number;
    readonly currency?: 'MXN' | 'USD';
  },
): Promise<string> {
  const serviceId = randomUUID();
  const versionId = randomUUID();
  await pool.query(
    `INSERT INTO catalog.services (id, tenant_id, code, name, status)
     VALUES ($1, $2, $3, $4, 'published')`,
    [serviceId, params.tenantId, `svc-${serviceId.slice(0, 12)}`, params.name],
  );
  await pool.query(
    `INSERT INTO catalog.service_versions (id, tenant_id, service_id, version_number, duration_minutes, price_minor, currency)
     VALUES ($1, $2, $3, 1, 30, $4, $5)`,
    [versionId, params.tenantId, serviceId, params.priceMinor, params.currency ?? 'MXN'],
  );
  await pool.query(
    `INSERT INTO catalog.service_branches (tenant_id, service_id, branch_id, enabled) VALUES ($1, $2, $3, true)`,
    [params.tenantId, serviceId, params.branchId],
  );
  return versionId;
}

/** Test cleanup for rows created by {@link insertCatalogService} (versions are immutable by trigger). */
export async function deleteCatalogForTenant(pool: Pool, tenantId: string): Promise<void> {
  await pool.query('DELETE FROM catalog.service_branches WHERE tenant_id = $1', [tenantId]);
  await pool.query(
    'ALTER TABLE catalog.service_versions DISABLE TRIGGER trg_catalog_service_versions_immutable',
  );
  try {
    await pool.query('DELETE FROM catalog.service_versions WHERE tenant_id = $1', [tenantId]);
  } finally {
    await pool.query(
      'ALTER TABLE catalog.service_versions ENABLE TRIGGER trg_catalog_service_versions_immutable',
    );
  }
  await pool.query('DELETE FROM catalog.services WHERE tenant_id = $1', [tenantId]);
}
