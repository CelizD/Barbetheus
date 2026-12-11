import type { Pool } from 'pg';
import { z } from 'zod';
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

export async function listChatMessages(pool: Pool, actor: VerifiedActorContext) {
  assertAuthorized(actor, { action: 'booking.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        readonly id: string;
        readonly branch_id: string;
        readonly customer_name: string;
        readonly sender_role: 'client' | 'reception' | 'barber';
        readonly sender_name: string;
        readonly body: string;
        readonly created_at: Date;
      }>(
        `SELECT id, branch_id, customer_name, sender_role, sender_name, body, created_at
         FROM messaging.client_chat_messages
         ORDER BY created_at DESC
         LIMIT 100`,
      );
      return res.rows.map((r) => ({
        id: r.id,
        branchId: r.branch_id,
        customerName: r.customer_name,
        senderRole: r.sender_role,
        senderName: r.sender_name,
        body: r.body,
        createdAt: r.created_at.toISOString(),
      }));
    },
  );
}

export async function sendChatMessage(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof chatMessageSchema>,
) {
  assertAuthorized(actor, { action: 'booking.write', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{ readonly id: string; readonly created_at: Date }>(
        `INSERT INTO messaging.client_chat_messages (
           tenant_id, branch_id, customer_name, sender_role, sender_name, body
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, created_at`,
        [
          actor.tenantId,
          input.branchId,
          input.customerName,
          input.senderRole,
          input.senderName,
          input.body,
        ],
      );
      return {
        id: res.rows[0]!.id,
        ...input,
        createdAt: res.rows[0]!.created_at.toISOString(),
      };
    },
  );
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
