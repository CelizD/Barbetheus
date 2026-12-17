import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import type { RequestId } from '@/shared/kernel/ids';
import type { TaxMode } from '../domain/calculator';

/** Tenant-wide tax configuration; the server, never the client, decides the tax (ADR-018). */
export const TAX_SETTING_KEY = 'sales.tax';

export const tenantTaxSettingSchema = z
  .object({
    rateBps: z.number().int().min(0).max(10_000),
    mode: z.enum(['exclusive', 'inclusive']),
  })
  .strict();

export interface TenantTaxSetting {
  readonly rateBps: number;
  readonly mode: TaxMode;
}

/** Applied until the tenant configures taxes: no tax (matches the previous default). */
export const DEFAULT_TENANT_TAX: TenantTaxSetting = { rateBps: 0, mode: 'exclusive' };

/** Reads the tenant tax inside an open tenant transaction. Malformed stored values fall back safely. */
export async function loadTenantTax(client: PoolClient): Promise<TenantTaxSetting> {
  const res = await client.query<{ setting_value: unknown }>(
    `SELECT setting_value FROM core.settings WHERE branch_id IS NULL AND setting_key = $1`,
    [TAX_SETTING_KEY],
  );
  const parsed = tenantTaxSettingSchema.safeParse(res.rows[0]?.setting_value);
  return parsed.success ? parsed.data : DEFAULT_TENANT_TAX;
}

export async function getTenantTaxSetting(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<TenantTaxSetting> {
  assertAuthorized(actor, { action: 'sales.read', tenantId: actor.tenantId });
  return withTenantTransaction(pool, { tenantId: actor.tenantId, userId: actor.userId }, (client) =>
    loadTenantTax(client),
  );
}

export async function updateTenantTaxSetting(
  pool: Pool,
  actor: VerifiedActorContext,
  input: TenantTaxSetting,
  meta: { readonly requestId: RequestId; readonly clientIp?: string | null },
): Promise<TenantTaxSetting> {
  assertAuthorized(actor, { action: 'tenant.manage', tenantId: actor.tenantId });
  const next = tenantTaxSettingSchema.parse(input);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const previous = await loadTenantTax(client);
      await client.query(
        `INSERT INTO core.settings (tenant_id, branch_id, setting_key, setting_value)
         VALUES ($1, NULL, $2, $3::jsonb)
         ON CONFLICT (tenant_id, COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), setting_key)
         DO UPDATE SET setting_value = EXCLUDED.setting_value`,
        [actor.tenantId, TAX_SETTING_KEY, JSON.stringify(next)],
      );
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'sales.tax_setting.updated',
        targetType: 'tenant',
        targetId: actor.tenantId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { previous, next },
      });
      return next;
    },
  );
}
