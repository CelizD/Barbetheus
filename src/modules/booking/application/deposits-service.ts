import type { Pool } from 'pg';
import type { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { assertAuthorized, assertBranchAccess, type VerifiedActorContext } from '@/modules/iam';
import type { CurrencyCode } from '@/shared/kernel/money';
import {
  DEFAULT_DEPOSIT_POLICY,
  type DepositPolicy,
  type upsertDepositPolicySchema,
} from '../domain/deposits';

interface RawDepositPolicyRow {
  readonly enabled: boolean;
  readonly mode: 'percent' | 'fixed';
  readonly percent_bps: number;
  readonly fixed_amount_minor: string | number;
  readonly currency: CurrencyCode;
  readonly free_cancel_hours: number;
  readonly no_show_forfeit: boolean;
}

function mapPolicyRow(row: RawDepositPolicyRow): DepositPolicy {
  return {
    enabled: row.enabled,
    mode: row.mode,
    percentBps: Number(row.percent_bps),
    fixedAmountMinor: Number(row.fixed_amount_minor),
    currency: row.currency,
    freeCancelHours: Number(row.free_cancel_hours),
    noShowForfeit: row.no_show_forfeit,
  };
}

export async function getBranchDepositPolicy(
  pool: Pool,
  actor: VerifiedActorContext,
  branchId: string,
): Promise<DepositPolicy> {
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<RawDepositPolicyRow>(
        `SELECT enabled, mode, percent_bps, fixed_amount_minor, currency,
              free_cancel_hours, no_show_forfeit
       FROM booking.deposit_policies
       WHERE branch_id = $1`,
        [branchId],
      );
      return res.rows[0] ? mapPolicyRow(res.rows[0]) : DEFAULT_DEPOSIT_POLICY;
    },
  );
}

export async function upsertBranchDepositPolicy(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof upsertDepositPolicySchema>,
): Promise<DepositPolicy> {
  assertAuthorized(actor, { action: 'booking.write', tenantId: actor.tenantId });
  assertBranchAccess(actor, input.branchId);

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<RawDepositPolicyRow>(
        `INSERT INTO booking.deposit_policies (
         tenant_id, branch_id, enabled, mode, percent_bps, fixed_amount_minor,
         currency, free_cancel_hours, no_show_forfeit
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (tenant_id, branch_id) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         mode = EXCLUDED.mode,
         percent_bps = EXCLUDED.percent_bps,
         fixed_amount_minor = EXCLUDED.fixed_amount_minor,
         currency = EXCLUDED.currency,
         free_cancel_hours = EXCLUDED.free_cancel_hours,
         no_show_forfeit = EXCLUDED.no_show_forfeit
       RETURNING enabled, mode, percent_bps, fixed_amount_minor, currency,
                 free_cancel_hours, no_show_forfeit`,
        [
          actor.tenantId,
          input.branchId,
          input.enabled,
          input.mode,
          input.percentBps,
          input.fixedAmountMinor,
          input.currency,
          input.freeCancelHours,
          input.noShowForfeit,
        ],
      );
      return mapPolicyRow(res.rows[0]!);
    },
  );
}
