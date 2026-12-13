import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import {
  depositProviderFromEnv,
  type DepositCheckoutProvider,
} from '@/adapters/stripe/deposit-checkout';
import { reconcileDepositSession } from '@/modules/booking';
import { postDepositSaleJournal } from '@/modules/finance';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { parseBranchId, type RequestId } from '@/shared/kernel/ids';
import { SUPPORTED_CURRENCIES, type CurrencyCode } from '@/shared/kernel/money';
import { calculateSaleTotals } from '../domain/calculator';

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
  lines: z
    .array(
      z.object({
        itemType: z.enum(['service', 'product']),
        serviceVersionId: z.string().uuid().optional(),
        providerResourceId: z.string().uuid().optional(),
        description: z.string().trim().min(1).max(200),
        quantity: z.number().int().positive(),
        unitPriceMinor: z.number().int().min(0),
        lineDiscountMinor: z.number().int().min(0).default(0),
        taxRateBps: z.number().int().min(0).max(10_000).default(0),
        taxMode: z.enum(['exclusive', 'inclusive']).default('exclusive'),
      }),
    )
    .min(1),
});

export const capturePaymentSchema = z.object({
  method: z.enum(['cash', 'card_tokenized', 'transfer', 'gift_card', 'credit']),
  amountMinor: z.number().int().positive(),
  tipMinor: z.number().int().min(0).default(0),
  currency: z.enum(SUPPORTED_CURRENCIES),
  cashSessionId: z.string().uuid().optional(),
  providerRef: z.string().trim().max(120).optional(),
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
  readonly depositProvider?: DepositCheckoutProvider | null;
}

function getPgErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function hashPayload(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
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
  assertAuthorized(actor, {
    action: 'cash.operate',
    tenantId: actor.tenantId,
    branchId: parseBranchId(input.branchId),
  });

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
        branch_id: string;
        version: number;
      }>(
        `SELECT id, status, opening_float_minor::text, branch_id, version
         FROM sales.cash_sessions
         WHERE id = $1
         FOR UPDATE`,
        [sessionId],
      );

      const session = sessionRes.rows[0];
      if (!session) {
        throw new AppError('NOT_FOUND');
      }
      assertAuthorized(actor, {
        action: 'cash.close',
        tenantId: actor.tenantId,
        branchId: parseBranchId(session.branch_id),
      });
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

/**
 * Creates a POS sale with frozen line snapshots and exact integer totals (FR-008, BR-030..BR-034, FIN-001).
 */
export async function createSale(
  pool: Pool,
  actor: VerifiedActorContext,
  input: CreateSaleInput,
  meta: PosCommandMeta,
): Promise<{
  readonly id: string;
  readonly status: 'open';
  readonly currency: CurrencyCode;
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  readonly taxMinor: number;
  readonly totalMinor: number;
  readonly paidMinor: number;
}> {
  assertAuthorized(actor, {
    action: 'sales.write',
    tenantId: actor.tenantId,
    branchId: parseBranchId(input.branchId),
  });

  const calculated = calculateSaleTotals({
    currency: input.currency,
    orderDiscountMinor: input.orderDiscountMinor,
    lines: input.lines,
  });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      if (input.appointmentId) {
        const appointment = (
          await client.query<{ branch_id: string; policy_snapshot: { onlineDeposit?: boolean } }>(
            'SELECT branch_id,policy_snapshot FROM booking.appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
            [actor.tenantId, input.appointmentId],
          )
        ).rows[0];
        if (!appointment || appointment.branch_id !== input.branchId)
          throw new AppError('NOT_FOUND');
        if (appointment.policy_snapshot?.onlineDeposit) throw new AppError('RULE_VIOLATION');
      }
      const saleRes = await client.query<{ id: string }>(
        `INSERT INTO sales.sales (
           tenant_id, branch_id, customer_id, appointment_id, cash_session_id,
           status, currency, subtotal_minor, discount_minor, tax_minor, total_minor, created_by_user_id
         )
         VALUES ($1, $2, $3, $4, $5, 'open', $6, $7, $8, $9, $10, $11)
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
        metadata: { totalMinor: calculated.totalMinor, currency: calculated.currency },
      });

      return {
        id: saleId,
        status: 'open' as const,
        currency: calculated.currency,
        subtotalMinor: calculated.subtotalMinor,
        discountMinor: calculated.discountMinor,
        taxMinor: calculated.taxMinor,
        totalMinor: calculated.totalMinor,
        paidMinor: 0,
      };
    },
  );
}

/**
 * Idempotent payment capture transitioning sale to `paid` when balance is covered (BR-035, SEC-006).
 */
export async function captureSalePayment(
  pool: Pool,
  actor: VerifiedActorContext,
  saleId: string,
  input: CapturePaymentInput,
  meta: PosCommandMeta,
): Promise<{
  readonly paymentId: string;
  readonly saleStatus: string;
  readonly paidMinor: number;
  readonly tipMinor: number;
  readonly remainingMinor: number;
  readonly replayed: boolean;
}> {
  assertAuthorized(actor, { action: 'sales.write', tenantId: actor.tenantId });

  if (!meta.idempotencyKey || meta.idempotencyKey.length < 8) {
    throw new AppError('VALIDATION_ERROR', {
      details: [
        { field: 'Idempotency-Key', issue: 'Header Idempotency-Key (8-128 chars) is required.' },
      ],
    });
  }

  const endpoint = `POST /api/v1/sales/${saleId}/payments`;
  const payloadHash = hashPayload(input);
  const expiresAtIso = new Date(Date.now() + 24 * 3_600_000).toISOString();

  // Before collecting the remaining balance, reconcile any linked provider credit.
  // to_jsonb preserves compatibility during an application-first rollout of 0046.
  const linked = await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => {
      const row = (
        await c.query<{ branch_id: string; deposit_order_id: string | null }>(
          "SELECT branch_id,to_jsonb(s)->>'deposit_order_id' AS deposit_order_id FROM sales.sales s WHERE id=$1",
          [saleId],
        )
      ).rows[0];
      if (!row) throw new AppError('NOT_FOUND');
      assertAuthorized(actor, {
        action: 'sales.write',
        tenantId: actor.tenantId,
        branchId: parseBranchId(row.branch_id),
      });
      if (!row.deposit_order_id) return null;
      const prior = (
        await c.query<{
          payload_hash: string;
          response_body: {
            paymentId: string;
            saleStatus: string;
            paidMinor: number;
            tipMinor: number;
            remainingMinor: number;
          };
        }>(
          'SELECT payload_hash,response_body FROM audit.idempotency_keys WHERE actor_user_id=$1 AND endpoint=$2 AND idempotency_key=$3',
          [actor.userId, endpoint, meta.idempotencyKey],
        )
      ).rows[0];
      if (prior) {
        if (prior.payload_hash !== payloadHash) throw new AppError('IDEMPOTENCY_MISMATCH');
        return { replay: prior.response_body } as const;
      }
      const deposit = (
        await c.query<{
          id: string;
          stripe_account_id: string;
          stripe_session_id: string | null;
          livemode: boolean;
        }>(
          "SELECT id,stripe_account_id,stripe_session_id,livemode FROM booking.stripe_deposit_orders WHERE tenant_id=$1 AND id=$2 AND state='applied' AND applied_sale_id=$3",
          [actor.tenantId, row.deposit_order_id, saleId],
        )
      ).rows[0];
      if (!deposit?.stripe_session_id) throw new AppError('CONFLICT');
      return { deposit } as const;
    },
  );
  if (linked && 'replay' in linked) return { ...linked.replay, replayed: true };
  if (linked && 'deposit' in linked) {
    const provider =
      meta.depositProvider === undefined ? depositProviderFromEnv() : meta.depositProvider;
    if (!provider || provider.livemode !== linked.deposit.livemode)
      throw new AppError('SERVICE_UNAVAILABLE');
    const verified = await reconcileDepositSession(
      pool,
      actor.tenantId,
      linked.deposit.id,
      provider,
      linked.deposit.stripe_account_id,
      linked.deposit.stripe_session_id!,
      meta.requestId,
    );
    if (verified.state !== 'applied') throw new AppError('CONFLICT');
  }

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const saleBranch = await client.query<{ branch_id: string }>(
        'SELECT branch_id FROM sales.sales WHERE id=$1',
        [saleId],
      );
      if (!saleBranch.rows[0]) throw new AppError('NOT_FOUND');
      assertAuthorized(actor, {
        action: 'sales.write',
        tenantId: actor.tenantId,
        branchId: parseBranchId(saleBranch.rows[0].branch_id),
      });
      // 1. Idempotency check
      const priorRes = await client.query<{
        payload_hash: string;
        response_body: {
          paymentId: string;
          saleStatus: string;
          paidMinor: number;
          tipMinor: number;
          remainingMinor: number;
        };
      }>(
        `SELECT payload_hash, response_body
         FROM audit.idempotency_keys
         WHERE actor_user_id = $1 AND endpoint = $2 AND idempotency_key = $3`,
        [actor.userId, endpoint, meta.idempotencyKey],
      );
      const prior = priorRes.rows[0];
      if (prior) {
        if (prior.payload_hash !== payloadHash) {
          throw new AppError('IDEMPOTENCY_MISMATCH');
        }
        return { ...prior.response_body, replayed: true };
      }

      // 2. Lock sale row FOR UPDATE
      const saleRes = await client.query<{
        status: string;
        currency: CurrencyCode;
        total_minor: string;
        paid_minor: string;
        tip_minor: string;
        cash_session_id: string | null;
        tax_minor: string;
        deposit_order_id: string | null;
      }>(
        `SELECT status, currency, total_minor::text, paid_minor::text, tip_minor::text, cash_session_id,tax_minor::text,to_jsonb(s)->>'deposit_order_id' AS deposit_order_id
         FROM sales.sales s
         WHERE id = $1
         FOR UPDATE`,
        [saleId],
      );
      const sale = saleRes.rows[0];
      if (!sale) {
        throw new AppError('NOT_FOUND');
      }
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

      if (sale.deposit_order_id) {
        const applied = await client.query(
          "SELECT id FROM booking.stripe_deposit_orders WHERE tenant_id=$1 AND id=$2 AND applied_sale_id=$3 AND state='applied' FOR UPDATE",
          [actor.tenantId, sale.deposit_order_id, saleId],
        );
        if (!applied.rowCount) throw new AppError('CONFLICT');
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

      const effectiveCashSessionId = input.cashSessionId ?? sale.cash_session_id;
      if (input.method === 'cash' && !effectiveCashSessionId) throw new AppError('RULE_VIOLATION');
      if (effectiveCashSessionId) {
        const cash = await client.query(
          "SELECT id FROM sales.cash_sessions WHERE id=$1 AND branch_id=$2 AND currency=$3 AND status='open' FOR UPDATE",
          [effectiveCashSessionId, saleBranch.rows[0].branch_id, input.currency],
        );
        if (!cash.rowCount) throw new AppError('RULE_VIOLATION');
      }

      const payRes = await client.query<{ id: string }>(
        `INSERT INTO sales.payments (
           tenant_id, sale_id, cash_session_id, method, amount_minor, tip_minor,
           currency, status, provider_ref, idempotency_key, created_by_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'captured', $8, $9, $10)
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
          meta.idempotencyKey,
          actor.userId,
        ],
      );
      const paymentId = payRes.rows[0]?.id;
      if (!paymentId) {
        throw new AppError('INTERNAL_ERROR');
      }

      // Record cash drawer inflow when paid in cash into an open cash session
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
            `cash-in-${meta.idempotencyKey}`,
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
        if (sale.deposit_order_id)
          await postDepositSaleJournal(
            client,
            {
              tenantId: actor.tenantId,
              branchId: saleBranch.rows[0].branch_id,
              userId: actor.userId,
              currency: sale.currency,
            },
            saleId,
            totalMinor,
            Number(sale.tax_minor),
            nextTip,
          );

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
        },
      });

      const responseBody = {
        paymentId,
        saleStatus: nextStatus,
        paidMinor: nextPaid,
        tipMinor: nextTip,
        remainingMinor: totalMinor - nextPaid,
      };

      await client.query(
        `INSERT INTO audit.idempotency_keys (
           tenant_id, actor_user_id, endpoint, idempotency_key,
           payload_hash, response_status, response_body, expires_at
         )
         VALUES ($1, $2, $3, $4, $5, 201, $6::jsonb, $7::timestamptz)`,
        [
          actor.tenantId,
          actor.userId,
          endpoint,
          meta.idempotencyKey,
          payloadHash,
          JSON.stringify(responseBody),
          expiresAtIso,
        ],
      );

      return { ...responseBody, replayed: false };
    },
  );
}

/**
 * Issues a compensating refund without editing the original payment (BR-036, BR-037, SEC-005 MFA required).
 */
export async function refundSale(
  pool: Pool,
  actor: VerifiedActorContext,
  saleId: string,
  input: RefundSaleInput,
  meta: PosCommandMeta,
): Promise<{
  readonly refundId: string;
  readonly saleStatus: 'partially_refunded' | 'refunded';
  readonly refundedMinor: number;
}> {
  // SEC-005 & SEC-011: sales.refund is a high-impact action requiring MFA
  assertAuthorized(actor, { action: 'sales.refund', tenantId: actor.tenantId });

  if (!meta.idempotencyKey || meta.idempotencyKey.length < 8) {
    throw new AppError('VALIDATION_ERROR', {
      details: [
        { field: 'Idempotency-Key', issue: 'Header Idempotency-Key (8-128 chars) is required.' },
      ],
    });
  }

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const saleRes = await client.query<{
        status: string;
        currency: CurrencyCode;
        paid_minor: string;
        refunded_minor: string;
        deposit_order_id: string | null;
      }>(
        `SELECT status, currency, paid_minor::text, refunded_minor::text,to_jsonb(s)->>'deposit_order_id' AS deposit_order_id
         FROM sales.sales s
         WHERE id = $1
         FOR UPDATE`,
        [saleId],
      );
      const sale = saleRes.rows[0];
      if (!sale) {
        throw new AppError('NOT_FOUND');
      }

      if (sale.deposit_order_id) throw new AppError('RULE_VIOLATION');
      const paidMinor = Number(sale.paid_minor);
      const refundedMinor = Number(sale.refunded_minor);
      if (refundedMinor + input.amountMinor > paidMinor) {
        throw new AppError('RULE_VIOLATION', {
          details: [
            { field: 'amountMinor', issue: 'Refund exceeds net captured amount (BR-036, DB-006).' },
          ],
        });
      }

      const payRes = await client.query<{ method: string; cash_session_id: string | null }>(
        `SELECT method, cash_session_id FROM sales.payments WHERE id = $1 AND sale_id = $2`,
        [input.paymentId, saleId],
      );
      const payment = payRes.rows[0];
      if (!payment) {
        throw new AppError('NOT_FOUND');
      }

      const effectiveCashSessionId = input.cashSessionId ?? payment.cash_session_id;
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
          meta.idempotencyKey,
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
            `cash-out-${meta.idempotencyKey}`,
            actor.userId,
          ],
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

      return {
        refundId,
        saleStatus: nextStatus,
        refundedMinor: nextRefunded,
      };
    },
  );
}
