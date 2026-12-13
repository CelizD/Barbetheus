import type { Pool } from 'pg';
import type { z } from 'zod';
import { depositPilotProvider } from '@/adapters/stripe/deposit-checkout';
import { stripeConnectFromEnv } from '@/adapters/stripe/connect';
import { getConnectStatus } from './stripe-connect-service';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import {
  assertAuthorized,
  assertInteractiveSession,
  type VerifiedActorContext,
} from '@/modules/iam';
import { recordAuditEvent } from '@/modules/audit';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import type { CurrencyCode } from '@/shared/kernel/money';
import {
  DEFAULT_DEPOSIT_POLICY,
  type DepositPolicy,
  type upsertDepositPolicySchema,
} from '../domain/deposits';

export interface RawDepositPolicyRow {
  readonly paid_booking_opt_in?: boolean;
  readonly enabled: boolean;
  readonly public_booking_opt_in: boolean;
  readonly mode: 'percent' | 'fixed';
  readonly percent_bps: number;
  readonly fixed_amount_minor: string | number;
  readonly currency: CurrencyCode;
  readonly free_cancel_hours: number;
  readonly no_show_forfeit: boolean;
}

export function mapPolicyRow(row: RawDepositPolicyRow): DepositPolicy {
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

async function pilotAvailable(pool: Pool, actor: VerifiedActorContext) {
  try {
    if (!depositPilotProvider()) return false;
    return (await getConnectStatus(pool, actor, stripeConnectFromEnv())).state === 'ready';
  } catch {
    return false;
  }
}
export async function getBranchDepositPolicy(
  pool: Pool,
  actor: VerifiedActorContext,
  branchId: string,
): Promise<
  DepositPolicy & {
    configured: boolean;
    publicBookingEnabled: boolean;
    paidBookingPilotAvailable: boolean;
    paidBookingEnabled: boolean;
  }
> {
  assertInteractiveSession(actor);
  if (actor.role !== 'owner') throw new AppError('FORBIDDEN');
  assertAuthorized(actor, { action: 'branch.manage', tenantId: actor.tenantId });
  const available = await pilotAvailable(pool, actor);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const branch = await client.query(
        "SELECT id FROM core.branches WHERE tenant_id=$1 AND id=$2 AND status='active' AND deleted_at IS NULL",
        [actor.tenantId, branchId],
      );
      if (branch.rowCount !== 1) throw new AppError('NOT_FOUND');
      const res = await client.query<RawDepositPolicyRow>(
        `SELECT enabled, public_booking_opt_in, mode, percent_bps, fixed_amount_minor, currency,
              free_cancel_hours, no_show_forfeit, (to_jsonb(d)->>'paid_booking_opt_in')::boolean AS paid_booking_opt_in
       FROM booking.deposit_policies d
       WHERE branch_id = $1`,
        [branchId],
      );
      return {
        ...(res.rows[0] ? mapPolicyRow(res.rows[0]) : DEFAULT_DEPOSIT_POLICY),
        configured: !!res.rows[0],
        paidBookingPilotAvailable: available,
        paidBookingEnabled: available && res.rows[0]?.paid_booking_opt_in === true,
        publicBookingEnabled: res.rows[0]?.public_booking_opt_in === true && !res.rows[0].enabled,
      };
    },
  );
}

export async function upsertBranchDepositPolicy(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof upsertDepositPolicySchema>,
  requestId: RequestId,
): Promise<
  DepositPolicy & {
    configured: true;
    publicBookingEnabled: boolean;
    paidBookingPilotAvailable: boolean;
    paidBookingEnabled: boolean;
  }
> {
  assertInteractiveSession(actor);
  if (actor.role !== 'owner') throw new AppError('FORBIDDEN');
  assertAuthorized(actor, { action: 'branch.manage', tenantId: actor.tenantId });

  const available = await pilotAvailable(pool, actor);
  if (
    input.paidBookingOptIn &&
    (!available ||
      !input.enabled ||
      (input.mode === 'percent' ? input.percentBps <= 0 : input.fixedAmountMinor <= 0))
  )
    throw new AppError('RULE_VIOLATION');
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const branch = await client.query(
        "SELECT id FROM core.branches WHERE tenant_id=$1 AND id=$2 AND status='active' AND deleted_at IS NULL FOR UPDATE",
        [actor.tenantId, input.branchId],
      );
      if (branch.rowCount !== 1) throw new AppError('NOT_FOUND');
      const before = (
        await client.query<{ enabled: boolean | null }>(
          "SELECT (to_jsonb(d)->>'paid_booking_opt_in')::boolean AS enabled FROM booking.deposit_policies d WHERE tenant_id=$1 AND branch_id=$2",
          [actor.tenantId, input.branchId],
        )
      ).rows[0];
      if (before?.enabled)
        await client.query(
          'UPDATE booking.deposit_policies SET paid_booking_opt_in=false WHERE tenant_id=$1 AND branch_id=$2',
          [actor.tenantId, input.branchId],
        );
      const res = await client.query<RawDepositPolicyRow>(
        `INSERT INTO booking.deposit_policies (
         tenant_id, branch_id, enabled, mode, percent_bps, fixed_amount_minor,
         currency, free_cancel_hours, no_show_forfeit, public_booking_opt_in
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOT $3::boolean)
       ON CONFLICT (tenant_id, branch_id) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         public_booking_opt_in = EXCLUDED.public_booking_opt_in,
         mode = EXCLUDED.mode,
         percent_bps = EXCLUDED.percent_bps,
         fixed_amount_minor = EXCLUDED.fixed_amount_minor,
         currency = EXCLUDED.currency,
         free_cancel_hours = EXCLUDED.free_cancel_hours,
         no_show_forfeit = EXCLUDED.no_show_forfeit
       RETURNING enabled, public_booking_opt_in, mode, percent_bps, fixed_amount_minor, currency,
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
      if (input.paidBookingOptIn) {
        const valid = await client.query(
          'SELECT id FROM core.branches WHERE tenant_id=$1 AND id=$2 AND currency=$3',
          [actor.tenantId, input.branchId, input.currency],
        );
        if (!valid.rowCount) throw new AppError('RULE_VIOLATION');
        await client.query(
          'UPDATE booking.deposit_policies SET paid_booking_opt_in=true WHERE tenant_id=$1 AND branch_id=$2',
          [actor.tenantId, input.branchId],
        );
      }
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'booking.deposit_policy.updated',
        targetType: 'branch',
        targetId: input.branchId,
        outcome: 'success',
        requestId,
        clientIp: null,
        metadata: {
          enabled: input.enabled,
          mode: input.mode,
          percentBps: input.percentBps,
          fixedAmountMinor: input.fixedAmountMinor,
        },
      });
      return {
        ...mapPolicyRow(res.rows[0]!),
        configured: true,
        paidBookingPilotAvailable: available,
        paidBookingEnabled: input.paidBookingOptIn === true,
        publicBookingEnabled: res.rows[0]!.public_booking_opt_in && !res.rows[0]!.enabled,
      };
    },
  );
}
