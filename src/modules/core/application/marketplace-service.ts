import type { Pool } from 'pg';

export interface MarketplaceShopSummary {
  readonly slug: string;
  readonly brandName: string;
  readonly defaultCurrency: string;
  readonly defaultTimezone: string;
  readonly branchCount: number;
  readonly serviceCount: number;
}

export async function listPublicMarketplaceShops(
  pool: Pool,
  query = '',
): Promise<readonly MarketplaceShopSummary[]> {
  const { rows } = await pool.query<{
    slug: string;
    brand_name: string;
    default_currency: string;
    default_timezone: string;
    branch_count: number;
    service_count: number;
  }>(`SELECT * FROM core.list_public_marketplace_shops($1)`, [query.trim().slice(0, 80)]);

  return rows.map((r) => ({
    slug: r.slug,
    brandName: r.brand_name,
    defaultCurrency: r.default_currency,
    defaultTimezone: r.default_timezone,
    branchCount: r.branch_count,
    serviceCount: r.service_count,
  }));
}
