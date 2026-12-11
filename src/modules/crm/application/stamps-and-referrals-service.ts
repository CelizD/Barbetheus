import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import {
  earnStamps,
  evaluateReferralRedemption,
  generateReferralCode,
  redeemFreeCut,
} from '../domain/stamps-and-referrals';

export const stampActionSchema = z.object({
  customerId: z.string().uuid(),
  action: z.enum(['earn', 'redeem']).default('earn'),
  stampsToAdd: z.number().int().min(1).max(10).default(1),
  stampsRequired: z.number().int().min(2).max(50).default(10),
});

export const referralActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('issue'),
    customerId: z.string().uuid(),
    customerName: z.string().trim().min(1).max(120),
    rewardPoints: z.number().int().min(0).max(5000).default(150),
  }),
  z.object({
    action: z.literal('redeem'),
    code: z.string().trim().min(4).max(32),
    referredCustomerId: z.string().uuid(),
  }),
]);

export const staffBlockSchema = z.object({
  branchId: z.string().uuid(),
  barberName: z.string().trim().min(2).max(120),
  blockType: z.enum(['break', 'lunch', 'internal']).default('break'),
  reason: z.string().trim().max(240).default(''),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
});

export async function listStampCards(pool: Pool, actor: VerifiedActorContext) {
  assertAuthorized(actor, { action: 'customer.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        readonly id: string;
        readonly customer_id: string;
        readonly stamps_collected: number;
        readonly stamps_required: number;
        readonly free_cuts_available: number;
        readonly total_redeemed: number;
      }>(
        `SELECT id, customer_id, stamps_collected, stamps_required, free_cuts_available, total_redeemed
         FROM crm.stamp_cards
         ORDER BY updated_at DESC`,
      );
      return res.rows.map((r) => ({
        id: r.id,
        customerId: r.customer_id,
        stampsCollected: r.stamps_collected,
        stampsRequired: r.stamps_required,
        freeCutsAvailable: r.free_cuts_available,
        totalRedeemed: r.total_redeemed,
      }));
    },
  );
}

export async function mutateStampCard(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof stampActionSchema>,
) {
  assertAuthorized(actor, { action: 'loyalty.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      await client.query(
        `INSERT INTO crm.stamp_cards (tenant_id, customer_id, stamps_required)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, customer_id) DO NOTHING`,
        [actor.tenantId, input.customerId, input.stampsRequired],
      );

      const curRes = await client.query<{
        readonly id: string;
        readonly stamps_collected: number;
        readonly stamps_required: number;
        readonly free_cuts_available: number;
        readonly total_redeemed: number;
      }>(
        `SELECT id, stamps_collected, stamps_required, free_cuts_available, total_redeemed
         FROM crm.stamp_cards
         WHERE customer_id = $1
         FOR UPDATE`,
        [input.customerId],
      );
      const row = curRes.rows[0];
      if (!row) {
        throw new AppError('NOT_FOUND', { details: [{ issue: 'Stamp card not found.' }] });
      }

      const current = {
        stampsCollected: row.stamps_collected,
        stampsRequired: row.stamps_required,
        freeCutsAvailable: row.free_cuts_available,
        totalRedeemed: row.total_redeemed,
      };

      const next =
        input.action === 'redeem'
          ? redeemFreeCut(current)
          : earnStamps(current, input.stampsToAdd).nextState;

      await client.query(
        `UPDATE crm.stamp_cards
         SET stamps_collected = $1, free_cuts_available = $2, total_redeemed = $3
         WHERE id = $4`,
        [next.stampsCollected, next.freeCutsAvailable, next.totalRedeemed, row.id],
      );

      return { id: row.id, customerId: input.customerId, ...next };
    },
  );
}

export async function listReferralCodes(pool: Pool, actor: VerifiedActorContext) {
  assertAuthorized(actor, { action: 'customer.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        readonly id: string;
        readonly customer_id: string;
        readonly code: string;
        readonly reward_points: number;
        readonly redemptions_count: number;
        readonly active: boolean;
      }>(
        `SELECT id, customer_id, code, reward_points, redemptions_count, active
         FROM crm.referral_codes
         ORDER BY created_at DESC`,
      );
      return res.rows.map((r) => ({
        id: r.id,
        customerId: r.customer_id,
        code: r.code,
        rewardPoints: r.reward_points,
        redemptionsCount: r.redemptions_count,
        active: r.active,
      }));
    },
  );
}

export async function processReferralAction(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof referralActionSchema>,
) {
  assertAuthorized(actor, { action: 'loyalty.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      if (input.action === 'issue') {
        const existing = await client.query<{
          readonly id: string;
          readonly code: string;
          readonly reward_points: number;
          readonly redemptions_count: number;
          readonly active: boolean;
        }>(
          `SELECT id, code, reward_points, redemptions_count, active
           FROM crm.referral_codes
           WHERE customer_id = $1`,
          [input.customerId],
        );
        if (existing.rows[0]) {
          const r = existing.rows[0];
          return {
            id: r.id,
            customerId: input.customerId,
            code: r.code,
            rewardPoints: r.reward_points,
            redemptionsCount: r.redemptions_count,
            active: r.active,
          };
        }

        const code = generateReferralCode(
          input.customerName,
          randomBytes(2).toString('hex').toUpperCase(),
        );
        const inserted = await client.query<{ readonly id: string }>(
          `INSERT INTO crm.referral_codes (tenant_id, customer_id, code, reward_points)
           VALUES ($1, $2, $3, $4)
           RETURNING id`,
          [actor.tenantId, input.customerId, code, input.rewardPoints],
        );
        return {
          id: inserted.rows[0]!.id,
          customerId: input.customerId,
          code,
          rewardPoints: input.rewardPoints,
          redemptionsCount: 0,
          active: true,
        };
      }

      const codeRes = await client.query<{
        readonly id: string;
        readonly customer_id: string;
        readonly reward_points: number;
        readonly active: boolean;
      }>(
        `SELECT id, customer_id, reward_points, active
         FROM crm.referral_codes
         WHERE upper(code) = upper($1)
         FOR UPDATE`,
        [input.code.trim()],
      );
      const refRow = codeRes.rows[0];
      if (!refRow) {
        throw new AppError('NOT_FOUND', { details: [{ issue: 'Referral code not found.' }] });
      }

      const dupRes = await client.query<{ readonly id: string }>(
        `SELECT id FROM crm.referral_redemptions WHERE referred_customer_id = $1`,
        [input.referredCustomerId],
      );

      const evalRes = evaluateReferralRedemption({
        referrerCustomerId: refRow.customer_id,
        referredCustomerId: input.referredCustomerId,
        active: refRow.active,
        alreadyRedeemed: dupRes.rows.length > 0,
        rewardPoints: refRow.reward_points,
      });

      if (!evalRes.allowed) {
        throw new AppError('CONFLICT', {
          details: [{ issue: `Referral rejected: ${evalRes.reason ?? 'invalid'}.` }],
        });
      }

      await client.query(
        `INSERT INTO crm.referral_redemptions (
           tenant_id, referral_code_id, referrer_customer_id, referred_customer_id, reward_points_awarded
         )
         VALUES ($1, $2, $3, $4, $5)`,
        [
          actor.tenantId,
          refRow.id,
          refRow.customer_id,
          input.referredCustomerId,
          evalRes.pointsForReferrer,
        ],
      );

      await client.query(
        `UPDATE crm.referral_codes SET redemptions_count = redemptions_count + 1 WHERE id = $1`,
        [refRow.id],
      );

      return {
        redeemed: true,
        referrerCustomerId: refRow.customer_id,
        referredCustomerId: input.referredCustomerId,
        pointsAwardedEach: evalRes.pointsForReferrer,
      };
    },
  );
}

export async function listStaffTimeBlocks(pool: Pool, actor: VerifiedActorContext) {
  assertAuthorized(actor, { action: 'booking.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        readonly id: string;
        readonly branch_id: string;
        readonly barber_name: string;
        readonly block_type: 'break' | 'lunch' | 'internal';
        readonly reason: string;
        readonly starts_at: Date;
        readonly ends_at: Date;
      }>(
        `SELECT id, branch_id, barber_name, block_type, reason, starts_at, ends_at
         FROM booking.staff_time_blocks
         ORDER BY starts_at ASC`,
      );
      return res.rows.map((r) => ({
        id: r.id,
        branchId: r.branch_id,
        barberName: r.barber_name,
        blockType: r.block_type,
        reason: r.reason,
        startsAt: r.starts_at.toISOString(),
        endsAt: r.ends_at.toISOString(),
      }));
    },
  );
}

export async function createStaffTimeBlock(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof staffBlockSchema>,
) {
  assertAuthorized(actor, { action: 'booking.write', tenantId: actor.tenantId });
  if (new Date(input.endsAt).getTime() <= new Date(input.startsAt).getTime()) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'endsAt', issue: 'endsAt must be after startsAt.' }],
    });
  }
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{ readonly id: string }>(
        `INSERT INTO booking.staff_time_blocks (
           tenant_id, branch_id, barber_name, block_type, reason, starts_at, ends_at, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id`,
        [
          actor.tenantId,
          input.branchId,
          input.barberName,
          input.blockType,
          input.reason,
          input.startsAt,
          input.endsAt,
          actor.userId,
        ],
      );
      return {
        id: res.rows[0]!.id,
        ...input,
      };
    },
  );
}
