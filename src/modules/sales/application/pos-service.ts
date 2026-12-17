import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, assertBranchAccess, type VerifiedActorContext } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import { SUPPORTED_CURRENCIES, type CurrencyCode } from '@/shared/kernel/money';
import { calculateSaleTotals, type SaleLineCalculationInput } from '../domain/calculator';
import { assertGiftCardRedeemable } from '../domain/commercial';
import { exceedsFreeDiscountLimit } from '../domain/pos-rules';
import { loadTenantTax } from './tax-settings';

export const openCashSessionSchema = z.object({
  branchId: z.string().uuid(),
  drawerCode: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,39}$/),
  currency: z.enum(SUPPORTED_CURRENCIES).default('MXN'),
  openingFloatMinor: z.number().int().min(0),
});

export const closeCashSessionSchema = z.object({
  countedCashMinor: z.number().int().min(0),
  expectedVersion: z.number().int().min(1).optional(),
  closeReason: z.string().trim().min(2).max(240).optional(),
});

export const createSaleSchema = z.object({
  branchId: z.string().uuid(),
  customerId: z.string().uuid().optional(),
  appointmentId: z.string().uuid().optional(),
  cashSessionId: z.string().uuid().optional(),
  currency: z.enum(SUPPORTED_CURRENCIES).default('MXN'),
  orderDiscountMinor: z.number().int().min(0).default(0),
  /** Mandatory whenever any manual discount is applied (BR-032). */
  discountReason: z.string().trim().min(2).max(240).optional(),
  lines: z
    .array(
      z
        .object({
          itemType: z.enum(['service', 'product']),
          /** Required for services: the server loads the catalog price (BR-030). */
          serviceVersionId: z.string().uuid().optional(),
          providerResourceId: z.string().uuid().optional(),
          /** Services use the catalog name; required for products. */
          description: z.string().trim().min(1).max(200).optional(),
          quantity: z.number().int().positive(),
          /** Ignored for services (catalog price wins); required for products. */
          unitPriceMinor: z.number().int().min(0).optional(),
          lineDiscountMinor: z.number().int().min(0).default(0),
        })
        .superRefine((line, ctx) => {
          if (line.itemType === 'service' && !line.serviceVersionId) {
            ctx.addIssue({
              code: 'custom',
              path: ['serviceVersionId'],
              message: 'serviceVersionId is required for service lines.',
            });
          }
          if (line.itemType === 'product') {
            if (line.unitPriceMinor === undefined) {
              ctx.addIssue({
                code: 'custom',
                path: ['unitPriceMinor'],
                message: 'unitPriceMinor is required for product lines.',
              });
            }
            if (!line.description) {
              ctx.addIssue({
                code: 'custom',
                path: ['description'],
                message: 'description is required for product lines.',
              });
            }
          }
        }),
    )
    .min(1),
});

export const capturePaymentSchema = z
  .object({
    method: z.enum(['cash', 'card_tokenized', 'transfer', 'gift_card', 'credit']),
    amountMinor: z.number().int().positive(),
    tipMinor: z.number().int().min(0).default(0),
    currency: z.enum(SUPPORTED_CURRENCIES),
    cashSessionId: z.string().uuid().optional(),
    providerRef: z.string().trim().max(120).optional(),
    /** Required for `gift_card` payments (BR-056). */
    giftCardId: z.string().uuid().optional(),
    /** Required for `credit` payments (BR-058). */
    membershipId: z.string().uuid().optional(),
  })
  .superRefine((p, ctx) => {
    if (p.method === 'gift_card' && !p.giftCardId) {
      ctx.addIssue({ code: 'custom', path: ['giftCardId'], message: 'giftCardId is required.' });
    }
    if (p.method !== 'gift_card' && p.giftCardId) {
      ctx.addIssue({
        code: 'custom',
        path: ['giftCardId'],
        message: 'Only for gift_card payments.',
      });
    }
    if (p.method === 'credit' && !p.membershipId) {
      ctx.addIssue({
        code: 'custom',
        path: ['membershipId'],
        message: 'membershipId is required.',
      });
    }
    if (p.method !== 'credit' && p.membershipId) {
      ctx.addIssue({
        code: 'custom',
        path: ['membershipId'],
        message: 'Only for credit payments.',
      });
    }
    if ((p.method === 'gift_card' || p.method === 'credit') && p.tipMinor > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['tipMinor'],
        message: 'Tips cannot be paid with gift cards or membership credits.',
      });
    }
  });

export const refundSaleSchema = z.object({
  paymentId: z.string().uuid(),
  amountMinor: z.number().int().positive(),
  reason: z.string().trim().min(2).max(240),
  cashSessionId: z.string().uuid().optional(),
});

export type OpenCashSessionInput = z.infer<typeof openCashSessionSchema>;
export type CloseCashSessionInput = z.infer<typeof closeCashSessionSchema>;
export type CreateSaleInput = z.infer<typeof createSaleSchema>;
export type CapturePaymentInput = z.infer<typeof capturePaymentSchema>;
export type RefundSaleInput = z.infer<typeof refundSaleSchema>;

export interface PosCommandMeta {
  readonly requestId: RequestId;
  readonly idempotencyKey?: string;
  readonly clientIp?: string | null;
}

function getPgErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function hashPayload(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
}

const IDEMPOTENCY_TTL_MS = 24 * 3_600_000;

function requireIdempotencyKey(meta: PosCommandMeta): string {
  const key = meta.idempotencyKey;
  if (!key || key.length < 8 || key.length > 128) {
    throw new AppError('VALIDATION_ERROR', {
      details: [
        { field: 'Idempotency-Key', issue: 'Header Idempotency-Key (8-128 chars) is required.' },
      ],
    });
  }
  return key;
}

/**
 * Derives a tenant-unique, actor-scoped storage key so two actors reusing the same client key
 * never collide on per-tenant unique indexes (DB-001). 64 hex chars, within the 8-128 CHECK.
 */
function scopedStorageKey(actorUserId: string, endpoint: string, key: string): string {
  return createHash('sha256')
    .update(`${actorUserId}\u0000${endpoint}\u0000${key}`, 'utf8')
    .digest('hex');
}

/**
 * Serializes concurrent requests with the same idempotency key (transaction-scoped advisory lock)
 * and returns the stored response when the request is a replay (SEC-006).
 */
async function replayOrLock<T>(
  client: PoolClient,
  actor: VerifiedActorContext,
  endpoint: string,
  key: string,
  payloadHash: string,
): Promise<T | undefined> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `${actor.tenantId}:${actor.userId}:${endpoint}:${key}`,
  ]);
  const res = await client.query<{ payload_hash: string; response_body: T }>(
    `SELECT payload_hash, response_body
     FROM audit.idempotency_keys
     WHERE tenant_id = $1 AND actor_user_id = $2 AND endpoint = $3 AND idempotency_key = $4`,
    [actor.tenantId, actor.userId, endpoint, key],
  );
  const prior = res.rows[0];
  if (!prior) return undefined;
  if (prior.payload_hash !== payloadHash) {
    throw new AppError('IDEMPOTENCY_MISMATCH');
  }
  return prior.response_body;
}

async function storeResponse(
  client: PoolClient,
  actor: VerifiedActorContext,
  endpoint: string,
  key: string,
  payloadHash: string,
  status: number,
  body: unknown,
): Promise<void> {
  await client.query(
    `INSERT INTO audit.idempotency_keys (
       tenant_id, actor_user_id, endpoint, idempotency_key,
       payload_hash, response_status, response_body, expires_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz)`,
    [
      actor.tenantId,
      actor.userId,
      endpoint,
      key,
      payloadHash,
      status,
      JSON.stringify(body),
      new Date(Date.now() + IDEMPOTENCY_TTL_MS).toISOString(),
    ],
  );
}

/**
 * Locks an OPEN cash session that belongs to the given branch and currency (BR-038).
 * FOR SHARE blocks a concurrent close until this transaction ends.
 */
async function assertUsableCashSession(
  client: PoolClient,
  cashSessionId: string,
  branchId: string,
  currency: CurrencyCode,
): Promise<void> {
  const res = await client.query<{ status: string; branch_id: string; currency: string }>(
    `SELECT status, branch_id, currency FROM sales.cash_sessions WHERE id = $1 FOR SHARE`,
    [cashSessionId],
  );
  const session = res.rows[0];
  if (!session) {
    throw new AppError('NOT_FOUND', { details: [{ field: 'cashSessionId', issue: 'Unknown.' }] });
  }
  if (
    session.status !== 'open' ||
    session.branch_id !== branchId ||
    session.currency !== currency
  ) {
    throw new AppError('RULE_VIOLATION', {
      details: [
        {
          field: 'cashSessionId',
          issue: 'Cash session must be open and match the sale branch and currency (BR-038).',
        },
      ],
    });
  }
}

/**
 * Opens a cash register session (BR-038: at most one open session per drawer/branch).
 */
export async function openCashSession(
  pool: Pool,
  actor: VerifiedActorContext,
  input: OpenCashSessionInput,
  meta: PosCommandMeta,
): Promise<{
  readonly id: string;
  readonly branchId: string;
  readonly drawerCode: string;
  readonly status: 'open';
  readonly currency: CurrencyCode;
  readonly openingFloatMinor: number;
  readonly version: number;
}> {
  assertAuthorized(actor, { action: 'cash.operate', tenantId: actor.tenantId });
  assertBranchAccess(actor, input.branchId);

  try {
    return await withTenantTransaction(
      pool,
      { tenantId: actor.tenantId, userId: actor.userId },
      async (client) => {
        const res = await client.query<{ id: string; version: number }>(
          `INSERT INTO sales.cash_sessions (
             tenant_id, branch_id, drawer_code, status, currency, opening_float_minor, opened_by_user_id
           )
           VALUES ($1, $2, $3, 'open', $4, $5, $6)
           RETURNING id, version`,
          [
            actor.tenantId,
            input.branchId,
            input.drawerCode,
            input.currency,
            input.openingFloatMinor,
            actor.userId,
          ],
        );

        const row = res.rows[0];
        if (!row) {
          throw new AppError('INTERNAL_ERROR');
        }

        await recordAuditEvent(client, {
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          action: 'sales.cash_session.opened',
          targetType: 'cash_session',
          targetId: row.id,
          outcome: 'success',
          requestId: meta.requestId,
          clientIp: meta.clientIp ?? null,
          metadata: {
            branchId: input.branchId,
            drawerCode: input.drawerCode,
            openingFloatMinor: input.openingFloatMinor,
            currency: input.currency,
          },
        });

        return {
          id: row.id,
          branchId: input.branchId,
          drawerCode: input.drawerCode,
          status: 'open' as const,
          currency: input.currency,
          openingFloatMinor: input.openingFloatMinor,
          version: row.version,
        };
      },
    );
  } catch (error) {
    if (getPgErrorCode(error) === '23505') {
      throw new AppError('CONFLICT', {
        details: [
          {
            field: 'drawerCode',
            issue: 'An open cash session already exists for this drawer (BR-038).',
          },
        ],
      });
    }
    throw error;
  }
}

/**
 * Atomically closes an open cash session with optimistic ETag/version check and difference calculation (BR-039).
 */
export async function closeCashSession(
  pool: Pool,
  actor: VerifiedActorContext,
  sessionId: string,
  input: CloseCashSessionInput,
  meta: PosCommandMeta,
): Promise<{
  readonly id: string;
  readonly status: 'closed';
  readonly expectedCashMinor: number;
  readonly countedCashMinor: number;
  readonly differenceMinor: number;
  readonly version: number;
}> {
  assertAuthorized(actor, { action: 'cash.close', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const sessionRes = await client.query<{
        id: string;
        status: string;
        opening_float_minor: string;
        version: number;
      }>(
        `SELECT id, status, opening_float_minor::text, version
         FROM sales.cash_sessions
         WHERE id = $1
         FOR UPDATE`,
        [sessionId],
      );

      const session = sessionRes.rows[0];
      if (!session) {
        throw new AppError('NOT_FOUND');
      }
      if (session.status !== 'open') {
        throw new AppError('CONFLICT', {
          details: [{ field: 'status', issue: 'Cash session is already closed.' }],
        });
      }
      if (input.expectedVersion !== undefined && session.version !== input.expectedVersion) {
        throw new AppError('CONFLICT', {
          details: [{ field: 'If-Match', issue: 'Cash session version mismatch.' }],
        });
      }

      const movRes = await client.query<{ total: string }>(
        `SELECT COALESCE(SUM(amount_minor), 0)::text AS total
         FROM sales.cash_movements
         WHERE cash_session_id = $1`,
        [sessionId],
      );

      const expectedCashMinor =
        Number(session.opening_float_minor) + Number(movRes.rows[0]?.total ?? '0');
      const differenceMinor = input.countedCashMinor - expectedCashMinor;

      const updated = await client.query<{ version: number }>(
        `UPDATE sales.cash_sessions
         SET status = 'closed',
             expected_cash_minor = $2,
             counted_cash_minor = $3,
             difference_minor = $4,
             closed_by_user_id = $5,
             close_reason = $6,
             closed_at = now(),
             version = version + 1
         WHERE id = $1
         RETURNING version`,
        [
          sessionId,
          expectedCashMinor,
          input.countedCashMinor,
          differenceMinor,
          actor.userId,
          input.closeReason ?? null,
        ],
      );

      const nextVersion = updated.rows[0]?.version ?? session.version + 1;

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'sales.cash_session.closed',
        targetType: 'cash_session',
        targetId: sessionId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          expectedCashMinor,
          countedCashMinor: input.countedCashMinor,
          differenceMinor,
        },
      });

      return {
        id: sessionId,
        status: 'closed' as const,
        expectedCashMinor,
        countedCashMinor: input.countedCashMinor,
        differenceMinor,
        version: nextVersion,
      };
    },
  );
}

export interface CreateSaleResult {
  readonly id: string;
  readonly status: 'open';
  readonly currency: CurrencyCode;
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  readonly taxMinor: number;
  readonly totalMinor: number;
  readonly paidMinor: number;
}

/**
 * Creates a POS sale with frozen line snapshots and exact integer totals (FR-008, BR-030..BR-034, FIN-001).
 *
 * Integrity rules enforced here (never trusted from the client):
 * - Idempotency-Key required; replays return the original sale (SEC-006).
 * - Service lines take name, price and currency from the active catalog version (BR-030).
 * - Manual discounts need a reason; above 20 % of gross they also need `sales.discount` (BR-032).
 * - A referenced cash session must be open and match branch and currency (BR-038).
 */
export async function createSale(
  pool: Pool,
  actor: VerifiedActorContext,
  input: CreateSaleInput,
  meta: PosCommandMeta,
): Promise<CreateSaleResult & { readonly replayed: boolean }> {
  assertAuthorized(actor, { action: 'sales.write', tenantId: actor.tenantId });
  assertBranchAccess(actor, input.branchId);
  const idempotencyKey = requireIdempotencyKey(meta);
  const endpoint = 'POST /api/v1/sales';
  const payloadHash = hashPayload(input);

  const requestedDiscountMinor =
    input.orderDiscountMinor + input.lines.reduce((sum, l) => sum + l.lineDiscountMinor, 0);
  if (requestedDiscountMinor > 0 && !input.discountReason) {
    throw new AppError('VALIDATION_ERROR', {
      details: [
        { field: 'discountReason', issue: 'A reason is required for manual discounts (BR-032).' },
      ],
    });
  }

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const prior = await replayOrLock<CreateSaleResult>(
        client,
        actor,
        endpoint,
        idempotencyKey,
        payloadHash,
      );
      if (prior) return { ...prior, replayed: true };

      if (input.cashSessionId) {
        await assertUsableCashSession(client, input.cashSessionId, input.branchId, input.currency);
      }

      // Tax comes from tenant configuration (ADR-018): any client-sent rate or mode is ignored.
      const tenantTax = await loadTenantTax(client);

      // Resolve catalog prices server-side (BR-030): client prices for services are ignored.
      const versionIds = [
        ...new Set(
          input.lines.flatMap((l) =>
            l.itemType === 'service' && l.serviceVersionId ? [l.serviceVersionId] : [],
          ),
        ),
      ];
      const catalog = new Map<
        string,
        { name: string; priceMinor: number; currency: string; serviceId: string }
      >();
      if (versionIds.length > 0) {
        const catRes = await client.query<{
          id: string;
          service_id: string;
          name: string;
          price_minor: string;
          currency: string;
          branch_enabled: boolean | null;
        }>(
          `SELECT sv.id, sv.service_id, s.name, sv.price_minor::text, sv.currency,
                  (SELECT sb.enabled FROM catalog.service_branches sb
                    WHERE sb.tenant_id = sv.tenant_id AND sb.service_id = sv.service_id
                      AND sb.branch_id = $2) AS branch_enabled
           FROM catalog.service_versions sv
           JOIN catalog.services s ON s.tenant_id = sv.tenant_id AND s.id = sv.service_id
           WHERE sv.id = ANY($1::uuid[])
             AND sv.valid_to IS NULL
             AND s.status = 'published'
             AND s.deleted_at IS NULL`,
          [versionIds, input.branchId],
        );
        for (const row of catRes.rows) {
          if (row.branch_enabled === false) continue; // explicitly disabled for this branch
          catalog.set(row.id, {
            name: row.name,
            priceMinor: Number(row.price_minor),
            currency: row.currency.trim(),
            serviceId: row.service_id,
          });
        }
      }

      const calcLines: SaleLineCalculationInput[] = input.lines.map((line, index) => {
        if (line.itemType === 'service') {
          const entry = line.serviceVersionId ? catalog.get(line.serviceVersionId) : undefined;
          if (!entry) {
            throw new AppError('RULE_VIOLATION', {
              details: [
                {
                  field: `lines.${index}.serviceVersionId`,
                  issue:
                    'Service version is not the active published version enabled for this branch (BR-030).',
                },
              ],
            });
          }
          if (entry.currency !== input.currency) {
            throw new AppError('RULE_VIOLATION', {
              details: [
                {
                  field: `lines.${index}.serviceVersionId`,
                  issue: 'Catalog price currency differs from the sale currency (DB-004).',
                },
              ],
            });
          }
          return {
            itemType: 'service',
            serviceVersionId: line.serviceVersionId,
            providerResourceId: line.providerResourceId,
            description: entry.name,
            quantity: line.quantity,
            unitPriceMinor: entry.priceMinor,
            lineDiscountMinor: line.lineDiscountMinor,
            taxRateBps: tenantTax.rateBps,
            taxMode: tenantTax.mode,
          };
        }
        return {
          itemType: 'product',
          providerResourceId: line.providerResourceId,
          description: line.description ?? '',
          quantity: line.quantity,
          unitPriceMinor: line.unitPriceMinor ?? 0,
          lineDiscountMinor: line.lineDiscountMinor,
          taxRateBps: tenantTax.rateBps,
          taxMode: tenantTax.mode,
        };
      });

      let calculated: ReturnType<typeof calculateSaleTotals>;
      try {
        calculated = calculateSaleTotals({
          currency: input.currency,
          orderDiscountMinor: input.orderDiscountMinor,
          lines: calcLines,
        });
      } catch (error) {
        if (error instanceof RangeError) {
          throw new AppError('VALIDATION_ERROR', { details: [{ issue: error.message }] });
        }
        throw error;
      }

      const grossMinor = calculated.lines.reduce((sum, l) => sum + l.grossMinor, 0);
      const discountNeedsPermission = exceedsFreeDiscountLimit(
        calculated.discountMinor,
        grossMinor,
      );
      if (discountNeedsPermission) {
        assertAuthorized(actor, { action: 'sales.discount', tenantId: actor.tenantId });
      }

      const saleRes = await client.query<{ id: string }>(
        `INSERT INTO sales.sales (
           tenant_id, branch_id, customer_id, appointment_id, cash_session_id,
           status, currency, subtotal_minor, discount_minor, tax_minor, total_minor,
           manual_discount_reason, created_by_user_id
         )
         VALUES ($1, $2, $3, $4, $5, 'open', $6, $7, $8, $9, $10, $11, $12)
         RETURNING id`,
        [
          actor.tenantId,
          input.branchId,
          input.customerId ?? null,
          input.appointmentId ?? null,
          input.cashSessionId ?? null,
          calculated.currency,
          calculated.subtotalMinor,
          calculated.discountMinor,
          calculated.taxMinor,
          calculated.totalMinor,
          calculated.discountMinor > 0 ? (input.discountReason ?? null) : null,
          actor.userId,
        ],
      );

      const saleId = saleRes.rows[0]?.id;
      if (!saleId) {
        throw new AppError('INTERNAL_ERROR');
      }

      for (const line of calculated.lines) {
        await client.query(
          `INSERT INTO sales.sale_lines (
             tenant_id, sale_id, item_type, service_version_id, provider_resource_id,
             description, quantity, unit_price_minor, gross_minor, line_discount_minor,
             order_discount_share_minor, tax_rate_bps, tax_mode, tax_minor, line_total_minor, currency
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
          [
            actor.tenantId,
            saleId,
            line.itemType,
            line.serviceVersionId,
            line.providerResourceId,
            line.description,
            line.quantity,
            line.unitPriceMinor,
            line.grossMinor,
            line.lineDiscountMinor,
            line.orderDiscountShareMinor,
            line.taxRateBps,
            line.taxMode,
            line.taxMinor,
            line.lineTotalMinor,
            calculated.currency,
          ],
        );
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'sales.sale.created',
        targetType: 'sale',
        targetId: saleId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          totalMinor: calculated.totalMinor,
          currency: calculated.currency,
          discountMinor: calculated.discountMinor,
          discountNeededPermission: discountNeedsPermission,
          ...(calculated.discountMinor > 0 ? { discountReason: input.discountReason } : {}),
        },
      });

      const result: CreateSaleResult = {
        id: saleId,
        status: 'open',
        currency: calculated.currency,
        subtotalMinor: calculated.subtotalMinor,
        discountMinor: calculated.discountMinor,
        taxMinor: calculated.taxMinor,
        totalMinor: calculated.totalMinor,
        paidMinor: 0,
      };
      await storeResponse(client, actor, endpoint, idempotencyKey, payloadHash, 201, result);
      return { ...result, replayed: false };
    },
  );
}

interface CaptureResponseBody {
  readonly paymentId: string;
  readonly saleStatus: string;
  readonly paidMinor: number;
  readonly tipMinor: number;
  readonly remainingMinor: number;
}

/**
 * Idempotent payment capture transitioning sale to `paid` when balance is covered (BR-035, SEC-006).
 * Prepaid methods really consume their instrument: gift cards are debited (BR-056) and membership
 * credits are consumed (BR-058) in the same transaction as the payment.
 */
export async function captureSalePayment(
  pool: Pool,
  actor: VerifiedActorContext,
  saleId: string,
  input: CapturePaymentInput,
  meta: PosCommandMeta,
): Promise<CaptureResponseBody & { readonly replayed: boolean }> {
  assertAuthorized(actor, { action: 'sales.write', tenantId: actor.tenantId });
  const idempotencyKey = requireIdempotencyKey(meta);
  const endpoint = `POST /api/v1/sales/${saleId}/payments`;
  const payloadHash = hashPayload(input);

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      // 1. Serialize same-key requests, then replay if already processed
      const prior = await replayOrLock<CaptureResponseBody>(
        client,
        actor,
        endpoint,
        idempotencyKey,
        payloadHash,
      );
      if (prior) return { ...prior, replayed: true };

      // 2. Lock sale row FOR UPDATE
      const saleRes = await client.query<{
        status: string;
        branch_id: string;
        customer_id: string | null;
        appointment_id: string | null;
        currency: CurrencyCode;
        total_minor: string;
        paid_minor: string;
        tip_minor: string;
        cash_session_id: string | null;
      }>(
        `SELECT status, branch_id, customer_id, appointment_id, currency, total_minor::text,
                paid_minor::text, tip_minor::text, cash_session_id
         FROM sales.sales
         WHERE id = $1
         FOR UPDATE`,
        [saleId],
      );
      const sale = saleRes.rows[0];
      if (!sale) {
        throw new AppError('NOT_FOUND');
      }
      assertBranchAccess(actor, sale.branch_id);
      if (sale.status !== 'open' && sale.status !== 'draft') {
        throw new AppError('CONFLICT', {
          details: [
            {
              field: 'status',
              issue: 'Sale cannot accept additional payments in its current state.',
            },
          ],
        });
      }
      if (sale.currency !== input.currency) {
        throw new AppError('RULE_VIOLATION', {
          details: [
            { field: 'currency', issue: 'Payment currency must match sale currency (DB-004).' },
          ],
        });
      }

      const totalMinor = Number(sale.total_minor);
      const currentPaid = Number(sale.paid_minor);
      const remainingBefore = totalMinor - currentPaid;
      if (input.amountMinor > remainingBefore) {
        throw new AppError('RULE_VIOLATION', {
          details: [
            { field: 'amountMinor', issue: 'Payment exceeds remaining sale balance (DB-006).' },
          ],
        });
      }

      // 3. Cash handling: cash requires an open session of this branch and currency (BR-038)
      const effectiveCashSessionId = input.cashSessionId ?? sale.cash_session_id;
      if (input.method === 'cash' && !effectiveCashSessionId) {
        throw new AppError('RULE_VIOLATION', {
          details: [
            {
              field: 'cashSessionId',
              issue: 'Cash payments require an open cash session (BR-038).',
            },
          ],
        });
      }
      if (effectiveCashSessionId) {
        await assertUsableCashSession(
          client,
          effectiveCashSessionId,
          sale.branch_id,
          sale.currency,
        );
      }

      // 4. Prepaid instruments: lock and validate before inserting the payment
      let giftCard: { balance: number } | undefined;
      let membership: { remaining: number } | undefined;
      if (input.method === 'gift_card' && input.giftCardId) {
        const gcRes = await client.query<{
          balance_minor: string;
          currency: string;
          status: 'active' | 'redeemed' | 'expired' | 'void';
          expires_at: Date | null;
        }>(
          `SELECT balance_minor::text, currency, status, expires_at
           FROM sales.gift_cards WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [actor.tenantId, input.giftCardId],
        );
        const gc = gcRes.rows[0];
        if (!gc)
          throw new AppError('NOT_FOUND', {
            details: [{ field: 'giftCardId', issue: 'Unknown.' }],
          });
        if (gc.currency.trim() !== sale.currency) {
          throw new AppError('RULE_VIOLATION', {
            details: [
              { field: 'giftCardId', issue: 'Gift card currency differs from the sale (DB-004).' },
            ],
          });
        }
        assertGiftCardRedeemable({
          status: gc.status,
          balanceMinor: Number(gc.balance_minor),
          requestedMinor: input.amountMinor,
          expiresAt: gc.expires_at,
        });
        giftCard = { balance: Number(gc.balance_minor) };
      }
      if (input.method === 'credit' && input.membershipId) {
        const mRes = await client.query<{
          customer_id: string;
          status: string;
          remaining_credits: number;
          currency: string;
          valid_from: Date;
          valid_to: Date | null;
        }>(
          `SELECT customer_id, status, remaining_credits, currency, valid_from, valid_to
           FROM crm.client_memberships WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [actor.tenantId, input.membershipId],
        );
        const m = mRes.rows[0];
        if (!m)
          throw new AppError('NOT_FOUND', {
            details: [{ field: 'membershipId', issue: 'Unknown.' }],
          });
        const nowMs = Date.now();
        const usable =
          m.status === 'active' &&
          m.remaining_credits >= 1 &&
          m.valid_from.getTime() <= nowMs &&
          (m.valid_to === null || m.valid_to.getTime() > nowMs);
        if (!usable) {
          throw new AppError('RULE_VIOLATION', {
            details: [
              {
                field: 'membershipId',
                issue: 'Membership inactive, expired or without credits (BR-058).',
              },
            ],
          });
        }
        if (!sale.customer_id || sale.customer_id !== m.customer_id) {
          throw new AppError('RULE_VIOLATION', {
            details: [
              {
                field: 'membershipId',
                issue: 'Membership must belong to the sale customer (BR-058).',
              },
            ],
          });
        }
        if (m.currency.trim() !== sale.currency) {
          throw new AppError('RULE_VIOLATION', {
            details: [
              {
                field: 'membershipId',
                issue: 'Membership currency differs from the sale (DB-004).',
              },
            ],
          });
        }
        // Credits only cover service lines: cumulative credit payments <= service lines total.
        const capRes = await client.query<{ service_total: string; credit_paid: string }>(
          `SELECT
             COALESCE((SELECT SUM(line_total_minor) FROM sales.sale_lines
                        WHERE sale_id = $1 AND item_type = 'service'), 0)::text AS service_total,
             COALESCE((SELECT SUM(amount_minor) FROM sales.payments
                        WHERE sale_id = $1 AND method = 'credit' AND status = 'captured'), 0)::text AS credit_paid`,
          [saleId],
        );
        const cap = capRes.rows[0];
        if (!cap || Number(cap.credit_paid) + input.amountMinor > Number(cap.service_total)) {
          throw new AppError('RULE_VIOLATION', {
            details: [
              {
                field: 'amountMinor',
                issue: 'Membership credits only cover service lines (BR-058).',
              },
            ],
          });
        }
        membership = { remaining: m.remaining_credits };
      }

      const payRes = await client.query<{ id: string }>(
        `INSERT INTO sales.payments (
           tenant_id, sale_id, cash_session_id, method, amount_minor, tip_minor,
           currency, status, provider_ref, idempotency_key, created_by_user_id,
           gift_card_id, client_membership_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'captured', $8, $9, $10, $11, $12)
         RETURNING id`,
        [
          actor.tenantId,
          saleId,
          effectiveCashSessionId,
          input.method,
          input.amountMinor,
          input.tipMinor,
          input.currency,
          input.providerRef ?? null,
          scopedStorageKey(actor.userId, endpoint, idempotencyKey),
          actor.userId,
          input.giftCardId ?? null,
          input.membershipId ?? null,
        ],
      );
      const paymentId = payRes.rows[0]?.id;
      if (!paymentId) {
        throw new AppError('INTERNAL_ERROR');
      }

      if (giftCard && input.giftCardId) {
        const nextBalance = giftCard.balance - input.amountMinor;
        await client.query(
          `UPDATE sales.gift_cards
           SET balance_minor = $3::bigint,
               status = CASE WHEN $3::bigint = 0 THEN 'redeemed' ELSE status END
           WHERE tenant_id = $1 AND id = $2`,
          [actor.tenantId, input.giftCardId, nextBalance],
        );
        await client.query(
          `INSERT INTO sales.gift_card_transactions (
             tenant_id, gift_card_id, tx_type, amount_minor, currency, idempotency_key, reference_sale_id
           )
           VALUES ($1, $2, 'redeem', $3, $4, $5, $6)`,
          [
            actor.tenantId,
            input.giftCardId,
            input.amountMinor,
            input.currency,
            `redeem-${paymentId}`,
            saleId,
          ],
        );
      }

      if (membership && input.membershipId) {
        await client.query(
          `UPDATE crm.client_memberships SET remaining_credits = $3 WHERE tenant_id = $1 AND id = $2`,
          [actor.tenantId, input.membershipId, membership.remaining - 1],
        );
        await client.query(
          `INSERT INTO crm.client_membership_usages (tenant_id, membership_id, appointment_id, credits_used)
           VALUES ($1, $2, $3, 1)`,
          [actor.tenantId, input.membershipId, sale.appointment_id],
        );
      }

      // Record cash drawer inflow when paid in cash into the validated open session
      if (input.method === 'cash' && effectiveCashSessionId) {
        await client.query(
          `INSERT INTO sales.cash_movements (
             tenant_id, cash_session_id, movement_type, amount_minor, currency,
             reason, reference_type, reference_id, idempotency_key, created_by_user_id
           )
           VALUES ($1, $2, 'sale_cash', $3, $4, 'Cobro en efectivo POS', 'payment', $5, $6, $7)`,
          [
            actor.tenantId,
            effectiveCashSessionId,
            input.amountMinor + input.tipMinor,
            input.currency,
            paymentId,
            `cash-in-${paymentId}`,
            actor.userId,
          ],
        );
      }

      const nextPaid = currentPaid + input.amountMinor;
      const nextTip = Number(sale.tip_minor) + input.tipMinor;
      const nextStatus = nextPaid === totalMinor ? 'paid' : 'open';

      await client.query(
        `UPDATE sales.sales
         SET paid_minor = $2,
             tip_minor = $3,
             status = $4,
             paid_at = CASE WHEN $4 = 'paid' THEN now() ELSE paid_at END,
             version = version + 1
         WHERE id = $1`,
        [saleId, nextPaid, nextTip, nextStatus],
      );

      if (nextStatus === 'paid') {
        await client.query(
          `INSERT INTO audit.outbox_events (tenant_id, event_type, payload, request_id)
           VALUES ($1, 'sale.paid', $2::jsonb, $3)`,
          [
            actor.tenantId,
            JSON.stringify({ saleId, totalMinor, currency: sale.currency }),
            meta.requestId,
          ],
        );
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'sales.payment.captured',
        targetType: 'sale',
        targetId: saleId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          paymentId,
          method: input.method,
          amountMinor: input.amountMinor,
          tipMinor: input.tipMinor,
          ...(input.giftCardId ? { giftCardId: input.giftCardId } : {}),
          ...(input.membershipId ? { membershipId: input.membershipId } : {}),
        },
      });

      const responseBody: CaptureResponseBody = {
        paymentId,
        saleStatus: nextStatus,
        paidMinor: nextPaid,
        tipMinor: nextTip,
        remainingMinor: totalMinor - nextPaid,
      };
      await storeResponse(client, actor, endpoint, idempotencyKey, payloadHash, 201, responseBody);
      return { ...responseBody, replayed: false };
    },
  );
}

interface RefundResponseBody {
  readonly refundId: string;
  readonly saleStatus: 'partially_refunded' | 'refunded';
  readonly refundedMinor: number;
}

/**
 * Issues a compensating refund without editing the original payment (BR-036, BR-037, SEC-005 MFA required).
 *
 * Rules: idempotent replay; sale must be `paid`/`partially_refunded`; refunds per payment are capped
 * at the payment amount (tips are not refundable here); cash refunds need an open same-branch
 * session; gift-card refunds restore the balance (compensating `refund` ledger row) and credit
 * refunds (full payment only) restore one membership credit (ADR-011, migration 0030).
 */
export async function refundSale(
  pool: Pool,
  actor: VerifiedActorContext,
  saleId: string,
  input: RefundSaleInput,
  meta: PosCommandMeta,
): Promise<RefundResponseBody & { readonly replayed: boolean }> {
  // SEC-005 & SEC-011: sales.refund is a high-impact action requiring MFA
  assertAuthorized(actor, { action: 'sales.refund', tenantId: actor.tenantId });
  const idempotencyKey = requireIdempotencyKey(meta);
  const endpoint = `POST /api/v1/sales/${saleId}/refunds`;
  const payloadHash = hashPayload(input);

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const prior = await replayOrLock<RefundResponseBody>(
        client,
        actor,
        endpoint,
        idempotencyKey,
        payloadHash,
      );
      if (prior) return { ...prior, replayed: true };

      const saleRes = await client.query<{
        status: string;
        branch_id: string;
        currency: CurrencyCode;
        paid_minor: string;
        refunded_minor: string;
      }>(
        `SELECT status, branch_id, currency, paid_minor::text, refunded_minor::text
         FROM sales.sales
         WHERE id = $1
         FOR UPDATE`,
        [saleId],
      );
      const sale = saleRes.rows[0];
      if (!sale) {
        throw new AppError('NOT_FOUND');
      }
      assertBranchAccess(actor, sale.branch_id);
      if (sale.status !== 'paid' && sale.status !== 'partially_refunded') {
        throw new AppError('CONFLICT', {
          details: [{ field: 'status', issue: 'Only paid sales can be refunded (BR-036).' }],
        });
      }

      const paidMinor = Number(sale.paid_minor);
      const refundedMinor = Number(sale.refunded_minor);
      if (refundedMinor + input.amountMinor > paidMinor) {
        throw new AppError('RULE_VIOLATION', {
          details: [
            { field: 'amountMinor', issue: 'Refund exceeds net captured amount (BR-036, DB-006).' },
          ],
        });
      }

      const payRes = await client.query<{
        method: string;
        cash_session_id: string | null;
        amount_minor: string;
        status: string;
      }>(
        `SELECT method, cash_session_id, amount_minor::text, status
         FROM sales.payments WHERE id = $1 AND sale_id = $2 FOR UPDATE`,
        [input.paymentId, saleId],
      );
      const payment = payRes.rows[0];
      if (!payment) {
        throw new AppError('NOT_FOUND');
      }
      if (payment.status !== 'captured') {
        throw new AppError('CONFLICT', {
          details: [{ field: 'paymentId', issue: 'Only captured payments can be refunded.' }],
        });
      }
      const paymentInstruments = await client.query<{
        gift_card_id: string | null;
        client_membership_id: string | null;
      }>(`SELECT gift_card_id, client_membership_id FROM sales.payments WHERE id = $1`, [
        input.paymentId,
      ]);
      const instrument = paymentInstruments.rows[0];
      // Membership credits are consumed one per payment, so they are restored all-or-nothing.
      if (payment.method === 'credit' && input.amountMinor !== Number(payment.amount_minor)) {
        throw new AppError('RULE_VIOLATION', {
          details: [
            {
              field: 'amountMinor',
              issue: 'Membership credit payments are refunded in full (BR-058).',
            },
          ],
        });
      }

      const prevRes = await client.query<{ total: string }>(
        `SELECT COALESCE(SUM(amount_minor), 0)::text AS total FROM sales.refunds WHERE payment_id = $1`,
        [input.paymentId],
      );
      if (
        Number(prevRes.rows[0]?.total ?? '0') + input.amountMinor >
        Number(payment.amount_minor)
      ) {
        throw new AppError('RULE_VIOLATION', {
          details: [
            {
              field: 'amountMinor',
              issue: 'Refund exceeds the amount of the original payment (BR-036).',
            },
          ],
        });
      }

      const effectiveCashSessionId = input.cashSessionId ?? payment.cash_session_id;
      if (payment.method === 'cash') {
        if (!effectiveCashSessionId) {
          throw new AppError('RULE_VIOLATION', {
            details: [
              {
                field: 'cashSessionId',
                issue: 'Cash refunds require an open cash session (BR-038).',
              },
            ],
          });
        }
        await assertUsableCashSession(
          client,
          effectiveCashSessionId,
          sale.branch_id,
          sale.currency,
        );
      }

      const refundRes = await client.query<{ id: string }>(
        `INSERT INTO sales.refunds (
           tenant_id, sale_id, payment_id, cash_session_id, amount_minor,
           currency, reason, idempotency_key, created_by_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          actor.tenantId,
          saleId,
          input.paymentId,
          effectiveCashSessionId,
          input.amountMinor,
          sale.currency,
          input.reason,
          scopedStorageKey(actor.userId, endpoint, idempotencyKey),
          actor.userId,
        ],
      );
      const refundId = refundRes.rows[0]?.id;
      if (!refundId) {
        throw new AppError('INTERNAL_ERROR');
      }

      if (payment.method === 'cash' && effectiveCashSessionId) {
        await client.query(
          `INSERT INTO sales.cash_movements (
             tenant_id, cash_session_id, movement_type, amount_minor, currency,
             reason, reference_type, reference_id, idempotency_key, created_by_user_id
           )
           VALUES ($1, $2, 'refund_cash', $3, $4, $5, 'refund', $6, $7, $8)`,
          [
            actor.tenantId,
            effectiveCashSessionId,
            -input.amountMinor,
            sale.currency,
            input.reason,
            refundId,
            `cash-out-${refundId}`,
            actor.userId,
          ],
        );
      }

      if (payment.method === 'gift_card' && instrument?.gift_card_id) {
        const gcRes = await client.query<{ balance_minor: string; status: string }>(
          `SELECT balance_minor::text, status FROM sales.gift_cards
           WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [actor.tenantId, instrument.gift_card_id],
        );
        const gc = gcRes.rows[0];
        if (!gc || (gc.status !== 'active' && gc.status !== 'redeemed')) {
          throw new AppError('RULE_VIOLATION', {
            details: [
              {
                field: 'paymentId',
                issue: 'Gift card is void or expired; cannot restore balance.',
              },
            ],
          });
        }
        await client.query(
          `UPDATE sales.gift_cards
           SET balance_minor = balance_minor + $3::bigint, status = 'active'
           WHERE tenant_id = $1 AND id = $2`,
          [actor.tenantId, instrument.gift_card_id, input.amountMinor],
        );
        await client.query(
          `INSERT INTO sales.gift_card_transactions (
             tenant_id, gift_card_id, tx_type, amount_minor, currency, idempotency_key, reference_sale_id
           )
           VALUES ($1, $2, 'refund', $3, $4, $5, $6)`,
          [
            actor.tenantId,
            instrument.gift_card_id,
            input.amountMinor,
            sale.currency,
            `refund-${refundId}`,
            saleId,
          ],
        );
      }

      if (payment.method === 'credit' && instrument?.client_membership_id) {
        await client.query(
          `UPDATE crm.client_memberships
           SET remaining_credits = LEAST(remaining_credits + 1, monthly_credits)
           WHERE tenant_id = $1 AND id = $2`,
          [actor.tenantId, instrument.client_membership_id],
        );
        await client.query(
          `INSERT INTO crm.client_membership_credit_restorations
             (tenant_id, membership_id, payment_id, refund_id, credits_restored)
           VALUES ($1, $2, $3, $4, 1)`,
          [actor.tenantId, instrument.client_membership_id, input.paymentId, refundId],
        );
      }

      const nextRefunded = refundedMinor + input.amountMinor;
      const nextStatus = nextRefunded === paidMinor ? 'refunded' : 'partially_refunded';

      await client.query(
        `UPDATE sales.sales
         SET refunded_minor = $2, status = $3, version = version + 1
         WHERE id = $1`,
        [saleId, nextRefunded, nextStatus],
      );

      await client.query(
        `INSERT INTO audit.outbox_events (tenant_id, event_type, payload, request_id)
         VALUES ($1, 'sale.refunded', $2::jsonb, $3)`,
        [
          actor.tenantId,
          JSON.stringify({ saleId, refundId, amountMinor: input.amountMinor }),
          meta.requestId,
        ],
      );

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'sales.sale.refunded',
        targetType: 'sale',
        targetId: saleId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { refundId, amountMinor: input.amountMinor, reason: input.reason },
      });

      const body: RefundResponseBody = {
        refundId,
        saleStatus: nextStatus,
        refundedMinor: nextRefunded,
      };
      await storeResponse(client, actor, endpoint, idempotencyKey, payloadHash, 201, body);
      return { ...body, replayed: false };
    },
  );
}
