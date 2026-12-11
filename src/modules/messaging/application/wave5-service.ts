import type { Pool } from 'pg';
import { z } from 'zod';
import { AppError } from '@/shared/http/errors';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';

export const chatMessageSchema = z.object({
  branchId: z.string().uuid(),
  customerName: z.string().trim().min(2).max(120),
  senderRole: z.enum(['client', 'reception', 'barber']).default('reception'),
  senderName: z.string().trim().min(2).max(120),
  body: z.string().trim().min(1).max(1000),
});

export const consumableRecipeSchema = z.object({
  serviceName: z.string().trim().min(2).max(160),
  productSku: z.string().trim().min(2).max(60),
  quantityPerService: z.number().int().min(1).max(10000),
  unitLabel: z.string().trim().min(1).max(20).default('ml'),
});

export const scheduledReportSchema = z.object({
  recipientEmail: z.string().trim().email().max(254),
  cadence: z.enum(['weekly', 'monthly']).default('weekly'),
  reportType: z.enum(['executive_pnl', 'commissions', 'inventory']).default('executive_pnl'),
});

// Fail closed until verified conversation membership and sender identity are available.
// Tenant-only RLS is not sufficient to authorize access to private chat messages.
export async function listChatMessages(_pool: Pool, _actor: VerifiedActorContext) {
  throw new AppError('FORBIDDEN');
}

export async function sendChatMessage(
  _pool: Pool,
  _actor: VerifiedActorContext,
  _input: z.infer<typeof chatMessageSchema>,
) {
  throw new AppError('FORBIDDEN');
}

export async function listServiceConsumables(pool: Pool, actor: VerifiedActorContext) {
  assertAuthorized(actor, { action: 'inventory.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        readonly id: string;
        readonly service_name: string;
        readonly product_sku: string;
        readonly quantity_per_service: number;
        readonly unit_label: string;
      }>(
        `SELECT id, service_name, product_sku, quantity_per_service, unit_label
         FROM inventory.service_consumables
         ORDER BY service_name ASC`,
      );
      return res.rows.map((r) => ({
        id: r.id,
        serviceName: r.service_name,
        productSku: r.product_sku,
        quantityPerService: r.quantity_per_service,
        unitLabel: r.unit_label,
      }));
    },
  );
}

export async function upsertServiceConsumable(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof consumableRecipeSchema>,
) {
  assertAuthorized(actor, { action: 'inventory.write', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{ readonly id: string }>(
        `INSERT INTO inventory.service_consumables (
           tenant_id, service_name, product_sku, quantity_per_service, unit_label
         )
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, service_name, product_sku)
         DO UPDATE SET quantity_per_service = EXCLUDED.quantity_per_service, unit_label = EXCLUDED.unit_label
         RETURNING id`,
        [
          actor.tenantId,
          input.serviceName,
          input.productSku,
          input.quantityPerService,
          input.unitLabel,
        ],
      );
      return { id: res.rows[0]!.id, ...input };
    },
  );
}

export async function listScheduledReports(pool: Pool, actor: VerifiedActorContext) {
  assertAuthorized(actor, { action: 'report.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        readonly id: string;
        readonly recipient_email: string;
        readonly cadence: 'weekly' | 'monthly';
        readonly report_type: 'executive_pnl' | 'commissions' | 'inventory';
        readonly active: boolean;
      }>(
        `SELECT id, recipient_email, cadence, report_type, active
         FROM core.scheduled_reports
         ORDER BY created_at DESC`,
      );
      return res.rows.map((r) => ({
        id: r.id,
        recipientEmail: r.recipient_email,
        cadence: r.cadence,
        reportType: r.report_type,
        active: r.active,
      }));
    },
  );
}

export async function createScheduledReport(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof scheduledReportSchema>,
) {
  assertAuthorized(actor, { action: 'report.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{ readonly id: string }>(
        `INSERT INTO core.scheduled_reports (
           tenant_id, recipient_email, cadence, report_type, active, created_by
         )
         VALUES ($1, $2, $3, $4, true, $5)
         RETURNING id`,
        [actor.tenantId, input.recipientEmail, input.cadence, input.reportType, actor.userId],
      );
      return { id: res.rows[0]!.id, ...input, active: true };
    },
  );
}
