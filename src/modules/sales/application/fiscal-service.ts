import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import type { CurrencyCode } from '@/shared/kernel/money';
import {
  buildCfdi40DraftXml,
  buildEscPosReceipt,
  type EscPosReceiptOutput,
} from '../domain/receipts-and-fiscal';

export const issueFiscalInvoiceSchema = z.object({
  issuerRfc: z.string().regex(/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/),
  issuerName: z.string().trim().min(2).max(200),
  issuerFiscalRegime: z
    .string()
    .regex(/^\d{3}$/)
    .default('601'),
  expeditionPostalCode: z.string().regex(/^\d{5}$/),
  recipientRfc: z.string().regex(/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/),
  recipientName: z.string().trim().min(2).max(200),
  recipientPostalCode: z.string().regex(/^\d{5}$/),
  recipientFiscalRegime: z
    .string()
    .regex(/^\d{3}$/)
    .default('616'),
  cfdiUse: z.string().trim().min(3).max(10).default('S01'),
});

export interface FiscalInvoiceResult {
  readonly invoiceId: string;
  readonly saleId: string;
  readonly status: string;
  readonly xmlPayload: string;
  readonly replayed: boolean;
}

/**
 * Builds an ESC/POS 58mm or 80mm thermal ticket for an existing tenant-scoped sale.
 */
export async function generateSaleThermalReceipt(
  pool: Pool,
  actor: VerifiedActorContext,
  saleId: string,
  widthMm: 58 | 80,
): Promise<EscPosReceiptOutput> {
  assertAuthorized(actor, { action: 'sales.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const saleRes = await client.query<{
        id: string;
        branch_name: string;
        tenant_name: string;
        currency: CurrencyCode;
        subtotal_minor: string;
        tax_minor: string;
        total_minor: string;
        created_at: Date;
      }>(
        `SELECT s.id, b.name AS branch_name, t.name AS tenant_name,
                s.currency, s.subtotal_minor, s.tax_minor, s.total_minor, s.created_at
         FROM sales.sales s
         JOIN core.branches b ON b.tenant_id = s.tenant_id AND b.id = s.branch_id
         JOIN iam.tenants t ON t.id = s.tenant_id
         WHERE s.tenant_id = $1 AND s.id = $2`,
        [actor.tenantId, saleId],
      );
      const sale = saleRes.rows[0];
      if (!sale) {
        throw new AppError('NOT_FOUND');
      }

      const linesRes = await client.query<{
        description: string;
        quantity: number;
        unit_price_minor: string;
        line_total_minor: string;
      }>(
        `SELECT description, quantity, unit_price_minor, line_total_minor
         FROM sales.sale_lines
         WHERE tenant_id = $1 AND sale_id = $2
         ORDER BY created_at ASC`,
        [actor.tenantId, saleId],
      );

      return buildEscPosReceipt({
        businessName: sale.tenant_name,
        branchName: sale.branch_name,
        saleId: sale.id,
        issuedAtIso: sale.created_at.toISOString(),
        currency: sale.currency,
        widthMm,
        lines: linesRes.rows.map((l) => ({
          description: l.description,
          quantity: l.quantity,
          unitPriceMinor: Number(l.unit_price_minor),
          lineTotalMinor: Number(l.line_total_minor),
        })),
        subtotalMinor: Number(sale.subtotal_minor),
        taxMinor: Number(sale.tax_minor),
        totalMinor: Number(sale.total_minor),
      });
    },
  );
}

/**
 * Idempotently generates and persists a CFDI 4.0 fiscal invoice draft for a sale.
 */
export async function issueSaleFiscalInvoice(
  pool: Pool,
  actor: VerifiedActorContext,
  saleId: string,
  input: z.infer<typeof issueFiscalInvoiceSchema>,
  meta: {
    readonly requestId: RequestId;
    readonly idempotencyKey?: string;
    readonly clientIp?: string | null;
  },
): Promise<FiscalInvoiceResult> {
  assertAuthorized(actor, { action: 'sales.write', tenantId: actor.tenantId });
  const idemKey = meta.idempotencyKey ?? `cfdi-${saleId}`;

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const existing = await client.query<{
        id: string;
        status: string;
        xml_payload: string;
        sale_id: string;
      }>(
        `SELECT id, status, xml_payload, sale_id
         FROM sales.fiscal_invoices
         WHERE tenant_id = $1 AND idempotency_key = $2`,
        [actor.tenantId, idemKey],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].sale_id !== saleId) throw new AppError('IDEMPOTENCY_MISMATCH');
        return {
          invoiceId: existing.rows[0].id,
          saleId,
          status: existing.rows[0].status,
          xmlPayload: existing.rows[0].xml_payload,
          replayed: true,
        };
      }

      const saleRes = await client.query<{
        id: string;
        currency: CurrencyCode;
        subtotal_minor: string;
        tax_minor: string;
        total_minor: string;
        created_at: Date;
      }>(
        `SELECT id, currency, subtotal_minor, tax_minor, total_minor, created_at
         FROM sales.sales
         WHERE tenant_id = $1 AND id = $2`,
        [actor.tenantId, saleId],
      );
      const sale = saleRes.rows[0];
      if (!sale) {
        throw new AppError('NOT_FOUND');
      }

      const linesRes = await client.query<{
        description: string;
        quantity: number;
        unit_price_minor: string;
        line_total_minor: string;
      }>(
        `SELECT description, quantity, unit_price_minor, line_total_minor
         FROM sales.sale_lines
         WHERE tenant_id = $1 AND sale_id = $2
         ORDER BY created_at ASC`,
        [actor.tenantId, saleId],
      );

      const xmlPayload = buildCfdi40DraftXml({
        folio: sale.id.slice(0, 8).toUpperCase(),
        issuedAtIso: sale.created_at.toISOString(),
        currency: sale.currency,
        issuerRfc: input.issuerRfc,
        issuerName: input.issuerName,
        issuerFiscalRegime: input.issuerFiscalRegime,
        expeditionPostalCode: input.expeditionPostalCode,
        recipientRfc: input.recipientRfc,
        recipientName: input.recipientName,
        recipientPostalCode: input.recipientPostalCode,
        recipientFiscalRegime: input.recipientFiscalRegime,
        cfdiUse: input.cfdiUse,
        lines: linesRes.rows.map((l) => ({
          description: l.description,
          quantity: l.quantity,
          unitPriceMinor: Number(l.unit_price_minor),
          lineTotalMinor: Number(l.line_total_minor),
        })),
        subtotalMinor: Number(sale.subtotal_minor),
        taxMinor: Number(sale.tax_minor),
        totalMinor: Number(sale.total_minor),
      });

      const inserted = await client.query<{ id: string; status: string }>(
        `INSERT INTO sales.fiscal_invoices (
           tenant_id, sale_id, issuer_rfc, recipient_rfc, recipient_name,
           recipient_postal_code, cfdi_use, fiscal_regime,
           subtotal_minor, tax_minor, total_minor, currency, status, xml_payload, idempotency_key
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'draft', $13, $14)
         RETURNING id, status`,
        [
          actor.tenantId,
          saleId,
          input.issuerRfc,
          input.recipientRfc,
          input.recipientName,
          input.recipientPostalCode,
          input.cfdiUse,
          input.recipientFiscalRegime,
          Number(sale.subtotal_minor),
          Number(sale.tax_minor),
          Number(sale.total_minor),
          sale.currency,
          xmlPayload,
          idemKey,
        ],
      );
      const row = inserted.rows[0]!;

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'sales.fiscal_invoice.draft_created',
        targetType: 'fiscal_invoice',
        targetId: row.id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          saleId,
          recipientRfc: input.recipientRfc,
          totalMinor: Number(sale.total_minor),
        },
      });

      return {
        invoiceId: row.id,
        saleId,
        status: row.status,
        xmlPayload,
        replayed: false,
      };
    },
  );
}
