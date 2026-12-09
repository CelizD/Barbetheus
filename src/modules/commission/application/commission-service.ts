import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import { SUPPORTED_CURRENCIES, type CurrencyCode } from '@/shared/kernel/money';
import {
  computeCommission,
  computeProportionalReversal,
  splitMultiProviderCommission,
  type CommissionTier,
  type PlanVersionCandidate,
} from '../domain/engine';

export const createCommissionPlanSchema = z.object({
  code: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,49}$/),
  name: z.string().trim().min(2).max(120),
  scopeType: z.enum(['tenant', 'branch', 'resource']).default('tenant'),
  branchId: z.string().uuid().optional(),
  resourceId: z.string().uuid().optional(),
  priority: z.number().int().default(0),
  baseType: z.enum(['gross', 'net_of_discount', 'net_of_tax', 'fixed']).default('net_of_tax'),
  formulaType: z.enum(['percentage', 'fixed', 'tiered_marginal']).default('percentage'),
  rateBps: z.number().int().min(0).max(10_000).default(0),
  fixedMinor: z.number().int().min(0).default(0),
  tiers: z
    .array(
      z.object({
        fromMinor: z.number().int().min(0),
        upToMinor: z.number().int().positive().nullable(),
        rateBps: z.number().int().min(0).max(10_000),
      }),
    )
    .default([]),
  currency: z.enum(SUPPORTED_CURRENCIES).default('MXN'),
});

export const calculateCommissionSchema = z.object({
  saleId: z.string().uuid(),
  saleLineId: z.string().uuid(),
  planVersionId: z.string().uuid(),
  quantity: z.number().int().positive(),
  grossMinor: z.number().int().min(0),
  netOfDiscountMinor: z.number().int().min(0),
  netOfTaxMinor: z.number().int().min(0),
  shares: z
    .array(
      z.object({
        resourceId: z.string().uuid(),
        shareBps: z.number().int().min(1).max(10_000),
      }),
    )
    .min(1),
});

export const createCommissionBatchSchema = z
  .object({
    branchId: z.string().uuid().optional(),
    periodStart: z.string().datetime({ offset: true }),
    periodEnd: z.string().datetime({ offset: true }),
    currency: z.enum(SUPPORTED_CURRENCIES),
    calculationIds: z.array(z.string().uuid()).min(1),
    payoutRef: z.string().trim().min(2).max(120),
  })
  .refine((d) => new Date(d.periodEnd).getTime() > new Date(d.periodStart).getTime(), {
    message: 'periodEnd must be strictly greater than periodStart.',
    path: ['periodEnd'],
  });

export type CreateCommissionPlanInput = z.infer<typeof createCommissionPlanSchema>;
export type CalculateCommissionInput = z.infer<typeof calculateCommissionSchema>;
export type CreateCommissionBatchInput = z.infer<typeof createCommissionBatchSchema>;

export interface CommissionAuditMeta {
  readonly requestId: RequestId;
  readonly idempotencyKey?: string;
  readonly clientIp?: string | null;
}

function getPgErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

export async function createCommissionPlan(
  pool: Pool,
  actor: VerifiedActorContext,
  input: CreateCommissionPlanInput,
  meta: CommissionAuditMeta,
): Promise<{
  readonly planId: string;
  readonly planVersionId: string;
  readonly versionNumber: number;
}> {
  assertAuthorized(actor, { action: 'commission.manage', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const planRes = await client.query<{ id: string }>(
        `INSERT INTO commission.plans (tenant_id, code, name, scope_type, branch_id, resource_id, priority)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [
          actor.tenantId,
          input.code,
          input.name,
          input.scopeType,
          input.branchId ?? null,
          input.resourceId ?? null,
          input.priority,
        ],
      );
      const planId = planRes.rows[0]?.id;
      if (!planId) throw new AppError('INTERNAL_ERROR');

      const verRes = await client.query<{ id: string }>(
        `INSERT INTO commission.plan_versions (
           tenant_id, plan_id, version_number, base_type, formula_type,
           rate_bps, fixed_minor, tiers_json, currency, status
         )
         VALUES ($1, $2, 1, $3, $4, $5, $6, $7::jsonb, $8, 'published')
         RETURNING id`,
        [
          actor.tenantId,
          planId,
          input.baseType,
          input.formulaType,
          input.rateBps,
          input.fixedMinor,
          JSON.stringify(input.tiers),
          input.currency,
        ],
      );
      const planVersionId = verRes.rows[0]?.id;
      if (!planVersionId) throw new AppError('INTERNAL_ERROR');

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'commission.plan.created',
        targetType: 'commission_plan',
        targetId: planId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { planVersionId, formulaType: input.formulaType, rateBps: input.rateBps },
      });

      return { planId, planVersionId, versionNumber: 1 };
    },
  );
}

/**
 * Computes and persists explainable multi-provider commission calculations (FR-010, BR-043).
 */
export async function calculateAndPersistCommissions(
  pool: Pool,
  actor: VerifiedActorContext,
  input: CalculateCommissionInput,
  meta: CommissionAuditMeta,
): Promise<{
  readonly calculations: readonly {
    readonly id: string;
    readonly beneficiaryResourceId: string;
    readonly shareBps: number;
    readonly commissionMinor: number;
    readonly currency: CurrencyCode;
  }[];
  readonly totalCommissionMinor: number;
}> {
  assertAuthorized(actor, { action: 'commission.manage', tenantId: actor.tenantId });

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
      const verRes = await client.query<{
        id: string;
        scope_type: 'tenant' | 'branch' | 'resource';
        priority: number;
        valid_from: Date;
        base_type: 'gross' | 'net_of_discount' | 'net_of_tax' | 'fixed';
        formula_type: 'percentage' | 'fixed' | 'tiered_marginal';
        rate_bps: number;
        fixed_minor: string;
        tiers_json: CommissionTier[];
        currency: CurrencyCode;
      }>(
        `SELECT pv.id, p.scope_type, p.priority, pv.valid_from, pv.base_type,
                pv.formula_type, pv.rate_bps, pv.fixed_minor::text, pv.tiers_json, pv.currency
         FROM commission.plan_versions pv
         JOIN commission.plans p ON p.tenant_id = pv.tenant_id AND p.id = pv.plan_id
         WHERE pv.id = $1 AND pv.status = 'published'`,
        [input.planVersionId],
      );

      const ver = verRes.rows[0];
      if (!ver) {
        throw new AppError('NOT_FOUND');
      }

      const plan: PlanVersionCandidate = {
        planVersionId: ver.id,
        scopeType: ver.scope_type,
        priority: ver.priority,
        validFromMs: ver.valid_from.getTime(),
        baseType: ver.base_type,
        formulaType: ver.formula_type,
        rateBps: ver.rate_bps,
        fixedMinor: Number(ver.fixed_minor),
        tiers: ver.tiers_json,
        currency: ver.currency,
      };

      const computed = computeCommission({
        plan,
        quantity: input.quantity,
        grossMinor: input.grossMinor,
        netOfDiscountMinor: input.netOfDiscountMinor,
        netOfTaxMinor: input.netOfTaxMinor,
      });

      const splits = splitMultiProviderCommission(
        computed.commissionMinor,
        computed.currency,
        input.shares,
      );

      const persisted: {
        id: string;
        beneficiaryResourceId: string;
        shareBps: number;
        commissionMinor: number;
        currency: CurrencyCode;
      }[] = [];

      for (const split of splits) {
        const calcKey = `${meta.idempotencyKey}:${split.resourceId}`;
        const explanation = {
          ...computed.explanation,
          shareBps: split.shareBps,
          allocatedCommissionMinor: split.commissionMinor,
        };

        const inserted = await client.query<{ id: string }>(
          `INSERT INTO commission.calculations (
             tenant_id, sale_id, sale_line_id, beneficiary_resource_id, plan_version_id,
             share_bps, base_minor, commission_minor, currency, status, explanation_json, idempotency_key
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'approved', $10::jsonb, $11)
           ON CONFLICT (tenant_id, idempotency_key) DO UPDATE SET status = commission.calculations.status
           RETURNING id`,
          [
            actor.tenantId,
            input.saleId,
            input.saleLineId,
            split.resourceId,
            ver.id,
            split.shareBps,
            computed.baseMinor,
            split.commissionMinor,
            computed.currency,
            JSON.stringify(explanation),
            calcKey,
          ],
        );

        const calcId = inserted.rows[0]?.id;
        if (!calcId) throw new AppError('INTERNAL_ERROR');

        persisted.push({
          id: calcId,
          beneficiaryResourceId: split.resourceId,
          shareBps: split.shareBps,
          commissionMinor: split.commissionMinor,
          currency: computed.currency,
        });
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'commission.calculated',
        targetType: 'sale',
        targetId: input.saleId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { totalCommissionMinor: computed.commissionMinor, count: persisted.length },
      });

      return {
        calculations: persisted,
        totalCommissionMinor: computed.commissionMinor,
      };
    },
  );
}

/**
 * Records a proportional compensating commission reversal without editing the original (BR-045).
 */
export async function reverseCommissionCalculation(
  pool: Pool,
  actor: VerifiedActorContext,
  calculationId: string,
  input: { readonly refundedBaseMinor: number; readonly reason: string },
  meta: CommissionAuditMeta,
): Promise<{ readonly reversalId: string; readonly reversalMinor: number }> {
  assertAuthorized(actor, { action: 'commission.manage', tenantId: actor.tenantId });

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
      const origRes = await client.query<{
        id: string;
        sale_id: string;
        sale_line_id: string;
        beneficiary_resource_id: string;
        plan_version_id: string;
        share_bps: number;
        base_minor: string;
        commission_minor: string;
        currency: CurrencyCode;
      }>(
        `SELECT id, sale_id, sale_line_id, beneficiary_resource_id, plan_version_id,
                share_bps, base_minor::text, commission_minor::text, currency
         FROM commission.calculations
         WHERE id = $1`,
        [calculationId],
      );
      const orig = origRes.rows[0];
      if (!orig) throw new AppError('NOT_FOUND');

      const reversalAmount = computeProportionalReversal({
        originalCommissionMinor: Number(orig.commission_minor),
        originalBaseMinor: Number(orig.base_minor),
        refundedBaseMinor: input.refundedBaseMinor,
      });

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO commission.calculations (
           tenant_id, sale_id, sale_line_id, beneficiary_resource_id, plan_version_id,
           share_bps, base_minor, commission_minor, currency, status,
           reverses_calculation_id, explanation_json, idempotency_key
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'reversed', $10, $11::jsonb, $12)
         RETURNING id`,
        [
          actor.tenantId,
          orig.sale_id,
          orig.sale_line_id,
          orig.beneficiary_resource_id,
          orig.plan_version_id,
          orig.share_bps,
          -input.refundedBaseMinor,
          -reversalAmount,
          orig.currency,
          calculationId,
          JSON.stringify({
            reversesCalculationId: calculationId,
            refundedBaseMinor: input.refundedBaseMinor,
            reason: input.reason,
          }),
          meta.idempotencyKey,
        ],
      );

      const reversalId = inserted.rows[0]?.id;
      if (!reversalId) throw new AppError('INTERNAL_ERROR');

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'commission.reversed',
        targetType: 'commission_calculation',
        targetId: reversalId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { reversesCalculationId: calculationId, reversalMinor: -reversalAmount },
      });

      return { reversalId, reversalMinor: -reversalAmount };
    },
  );
}

/**
 * Pays a batch of commission calculations; UNIQUE (tenant_id, calculation_id) guarantees each calculation is paid once (BR-046).
 */
export async function createAndPayCommissionBatch(
  pool: Pool,
  actor: VerifiedActorContext,
  input: CreateCommissionBatchInput,
  meta: CommissionAuditMeta,
): Promise<{ readonly batchId: string; readonly totalMinor: number; readonly itemCount: number }> {
  assertAuthorized(actor, { action: 'commission.manage', tenantId: actor.tenantId });

  try {
    return await withTenantTransaction(
      pool,
      { tenantId: actor.tenantId, userId: actor.userId },
      async (client) => {
        const calcsRes = await client.query<{
          id: string;
          commission_minor: string;
          currency: CurrencyCode;
        }>(
          `SELECT id, commission_minor::text, currency
           FROM commission.calculations
           WHERE id = ANY($1::uuid[])
           FOR UPDATE`,
          [input.calculationIds],
        );

        if (calcsRes.rows.length !== input.calculationIds.length) {
          throw new AppError('NOT_FOUND');
        }

        let totalMinor = 0;
        for (const row of calcsRes.rows) {
          if (row.currency !== input.currency) {
            throw new AppError('RULE_VIOLATION', {
              details: [
                {
                  field: 'currency',
                  issue: 'All batch calculations must match batch currency (DB-004).',
                },
              ],
            });
          }
          totalMinor += Number(row.commission_minor);
        }

        const batchRes = await client.query<{ id: string }>(
          `INSERT INTO commission.batches (
             tenant_id, branch_id, period_start, period_end, currency, total_minor,
             status, payout_ref, created_by_user_id, approved_by_user_id, paid_at
           )
           VALUES ($1, $2, $3::timestamptz, $4::timestamptz, $5, $6, 'paid', $7, $8, $8, now())
           RETURNING id`,
          [
            actor.tenantId,
            input.branchId ?? null,
            input.periodStart,
            input.periodEnd,
            input.currency,
            totalMinor,
            input.payoutRef,
            actor.userId,
          ],
        );
        const batchId = batchRes.rows[0]?.id;
        if (!batchId) throw new AppError('INTERNAL_ERROR');

        for (const calcId of input.calculationIds) {
          await client.query(
            `INSERT INTO commission.batch_items (tenant_id, batch_id, calculation_id)
             VALUES ($1, $2, $3)`,
            [actor.tenantId, batchId, calcId],
          );
        }

        await client.query(
          `UPDATE commission.calculations SET status = 'paid' WHERE id = ANY($1::uuid[]) AND status <> 'reversed'`,
          [input.calculationIds],
        );

        await recordAuditEvent(client, {
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          action: 'commission.batch.paid',
          targetType: 'commission_batch',
          targetId: batchId,
          outcome: 'success',
          requestId: meta.requestId,
          clientIp: meta.clientIp ?? null,
          metadata: {
            totalMinor,
            itemCount: input.calculationIds.length,
            payoutRef: input.payoutRef,
          },
        });

        return { batchId, totalMinor, itemCount: input.calculationIds.length };
      },
    );
  } catch (error) {
    if (getPgErrorCode(error) === '23505') {
      throw new AppError('CONFLICT', {
        details: [
          {
            field: 'calculationIds',
            issue:
              'One or more commission calculations have already been paid in another batch (BR-046).',
          },
        ],
      });
    }
    throw error;
  }
}
