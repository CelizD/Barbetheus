import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import type { CurrencyCode } from '@/shared/kernel/money';
import {
  assertGiftCardRedeemable,
  selectBestPromotion,
  type PromotionCandidate,
  type SelectedPromotionOutcome,
} from '../domain/commercial';

export const issueGiftCardSchema = z.object({
  code: z.string().regex(/^[A-Z0-9-]{6,32}$/),
  initialAmountMinor: z.number().int().positive(),
  currency: z.enum(['MXN', 'USD']).default('MXN'),
  expiresAt: z.string().datetime().optional(),
});

export const redeemGiftCardSchema = z.object({
  amountMinor: z.number().int().positive(),
  referenceSaleId: z.string().uuid().optional(),
});

export const createPromotionSchema = z.object({
  code: z.string().regex(/^[A-Z0-9_-]{3,32}$/),
  name: z.string().trim().min(2).max(120),
  discountType: z.enum(['percentage_bps', 'fixed_minor']),
  discountValue: z.number().int().positive(),
  currency: z.enum(['MXN', 'USD']).default('MXN'),
  stackable: z.boolean().default(false),
  minSubtotalMinor: z.number().int().min(0).default(0),
});

export const evaluatePromotionsSchema = z.object({
  subtotalMinor: z.number().int().min(0),
  currency: z.enum(['MXN', 'USD']).default('MXN'),
  codes: z.array(z.string().trim().min(3).max(32)).min(1).max(10),
});

export const createClientMembershipSchema = z.object({
  customerId: z.string().uuid(),
  planName: z.string().trim().min(2).max(120),
  monthlyCredits: z.number().int().min(1).max(100),
  priceMinor: z.number().int().min(0),
  currency: z.enum(['MXN', 'USD']).default('MXN'),
});

export interface CommercialAuditMeta {
  readonly requestId: RequestId;
  readonly idempotencyKey?: string;
  readonly clientIp?: string | null;
}

/**
 * Issues a gift card recorded as a liability with immutable issue transaction (BR-056).
 */
export async function issueGiftCard(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof issueGiftCardSchema>,
  meta: CommercialAuditMeta,
): Promise<{ readonly id: string; readonly code: string; readonly balanceMinor: number }> {
  assertAuthorized(actor, { action: 'sales.write', tenantId: actor.tenantId });
  const idemKey = meta.idempotencyKey ?? `gc-issue-${input.code}`;

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const cardRes = await client.query<{ id: string; code: string; balance_minor: string }>(
        `INSERT INTO sales.gift_cards (
           tenant_id, code, initial_amount_minor, balance_minor, currency, status, expires_at
         )
         VALUES ($1, $2, $3, $3, $4, 'active', $5)
         RETURNING id, code, balance_minor`,
        [
          actor.tenantId,
          input.code,
          input.initialAmountMinor,
          input.currency,
          input.expiresAt ?? null,
        ],
      );
      const card = cardRes.rows[0]!;

      await client.query(
        `INSERT INTO sales.gift_card_transactions (
           tenant_id, gift_card_id, tx_type, amount_minor, currency, idempotency_key
         )
         VALUES ($1, $2, 'issue', $3, $4, $5)`,
        [actor.tenantId, card.id, input.initialAmountMinor, input.currency, idemKey],
      );

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'sales.gift_card.issued',
        targetType: 'gift_card',
        targetId: card.id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          code: card.code,
          amountMinor: input.initialAmountMinor,
          currency: input.currency,
        },
      });

      return { id: card.id, code: card.code, balanceMinor: Number(card.balance_minor) };
    },
  );
}

/**
 * Idempotently redeems gift card balance atomically with row lock (BR-056).
 */
export async function redeemGiftCard(
  pool: Pool,
  actor: VerifiedActorContext,
  giftCardId: string,
  input: z.infer<typeof redeemGiftCardSchema>,
  meta: CommercialAuditMeta,
): Promise<{
  readonly giftCardId: string;
  readonly balanceMinor: number;
  readonly replayed: boolean;
}> {
  assertAuthorized(actor, { action: 'sales.write', tenantId: actor.tenantId });
  if (!meta.idempotencyKey) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'Idempotency-Key', issue: 'Idempotency-Key header is required.' }],
    });
  }
  const idempotencyKey = meta.idempotencyKey;

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const existingTx = await client.query<{ id: string }>(
        `SELECT id FROM sales.gift_card_transactions
         WHERE tenant_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [actor.tenantId, idempotencyKey],
      );

      const cardRes = await client.query<{
        id: string;
        status: 'active' | 'redeemed' | 'expired' | 'void';
        balance_minor: string;
        currency: CurrencyCode;
        expires_at: Date | null;
      }>(
        `SELECT id, status, balance_minor, currency, expires_at
         FROM sales.gift_cards
         WHERE tenant_id = $1 AND id = $2
         FOR UPDATE`,
        [actor.tenantId, giftCardId],
      );
      const card = cardRes.rows[0];
      if (!card) {
        throw new AppError('NOT_FOUND');
      }

      if (existingTx.rows[0]) {
        return {
          giftCardId: card.id,
          balanceMinor: Number(card.balance_minor),
          replayed: true,
        };
      }

      const currentBalance = Number(card.balance_minor);
      assertGiftCardRedeemable({
        status: card.status,
        balanceMinor: currentBalance,
        requestedMinor: input.amountMinor,
        expiresAt: card.expires_at,
      });

      const nextBalance = currentBalance - input.amountMinor;
      const nextStatus = nextBalance === 0 ? 'redeemed' : 'active';

      await client.query(
        `UPDATE sales.gift_cards SET balance_minor = $3, status = $4 WHERE tenant_id = $1 AND id = $2`,
        [actor.tenantId, card.id, nextBalance, nextStatus],
      );

      await client.query(
        `INSERT INTO sales.gift_card_transactions (
           tenant_id, gift_card_id, tx_type, amount_minor, currency, idempotency_key, reference_sale_id
         )
         VALUES ($1, $2, 'redeem', $3, $4, $5, $6)`,
        [
          actor.tenantId,
          card.id,
          input.amountMinor,
          card.currency,
          idempotencyKey,
          input.referenceSaleId ?? null,
        ],
      );

      return { giftCardId: card.id, balanceMinor: nextBalance, replayed: false };
    },
  );
}

export async function createPromotion(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof createPromotionSchema>,
  meta: CommercialAuditMeta,
): Promise<{ readonly id: string; readonly code: string }> {
  assertAuthorized(actor, { action: 'catalog.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{ id: string; code: string }>(
        `INSERT INTO catalog.promotions (
           tenant_id, code, name, discount_type, discount_value, currency, stackable, min_subtotal_minor
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, code`,
        [
          actor.tenantId,
          input.code,
          input.name,
          input.discountType,
          input.discountValue,
          input.currency,
          input.stackable,
          input.minSubtotalMinor,
        ],
      );
      const promo = res.rows[0]!;
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'catalog.promotion.created',
        targetType: 'promotion',
        targetId: promo.id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { code: promo.code, stackable: input.stackable },
      });
      return promo;
    },
  );
}

/**
 * Evaluates active tenant promotions and returns the best legal discount combination (BR-057).
 */
export async function evaluatePromotions(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof evaluatePromotionsSchema>,
): Promise<SelectedPromotionOutcome> {
  assertAuthorized(actor, { action: 'sales.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        id: string;
        code: string;
        name: string;
        discount_type: 'percentage_bps' | 'fixed_minor';
        discount_value: string;
        currency: CurrencyCode;
        stackable: boolean;
        min_subtotal_minor: string;
      }>(
        `SELECT id, code, name, discount_type, discount_value, currency, stackable, min_subtotal_minor
         FROM catalog.promotions
         WHERE tenant_id = $1
           AND active = true
           AND code = ANY($2::text[])
           AND (valid_to IS NULL OR valid_to > now())`,
        [actor.tenantId, input.codes],
      );

      const candidates: PromotionCandidate[] = res.rows.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        discountType: r.discount_type,
        discountValue: Number(r.discount_value),
        currency: r.currency,
        stackable: r.stackable,
        minSubtotalMinor: Number(r.min_subtotal_minor),
      }));

      return selectBestPromotion(input.subtotalMinor, input.currency, candidates);
    },
  );
}

/**
 * Creates a versioned client membership with monthly credits (BR-058).
 */
export async function createClientMembership(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof createClientMembershipSchema>,
  meta: CommercialAuditMeta,
): Promise<{ readonly id: string; readonly remainingCredits: number; readonly status: string }> {
  assertAuthorized(actor, { action: 'loyalty.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{ id: string; remaining_credits: number; status: string }>(
        `INSERT INTO crm.client_memberships (
           tenant_id, customer_id, plan_name, version_number, monthly_credits, remaining_credits, price_minor, currency
         )
         VALUES ($1, $2, $3, 1, $4, $4, $5, $6)
         RETURNING id, remaining_credits, status`,
        [
          actor.tenantId,
          input.customerId,
          input.planName,
          input.monthlyCredits,
          input.priceMinor,
          input.currency,
        ],
      );
      const row = res.rows[0]!;
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'crm.client_membership.created',
        targetType: 'client_membership',
        targetId: row.id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { planName: input.planName, monthlyCredits: input.monthlyCredits },
      });
      return { id: row.id, remainingCredits: row.remaining_credits, status: row.status };
    },
  );
}

/**
 * Consumes 1+ credits from an active client membership, recording an immutable usage row (BR-058).
 */
export async function consumeClientMembershipCredit(
  pool: Pool,
  actor: VerifiedActorContext,
  membershipId: string,
  credits: number,
  appointmentId?: string,
): Promise<{ readonly remainingCredits: number }> {
  assertAuthorized(actor, { action: 'loyalty.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const mRes = await client.query<{ status: string; remaining_credits: number }>(
        `SELECT status, remaining_credits FROM crm.client_memberships
         WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [actor.tenantId, membershipId],
      );
      const m = mRes.rows[0];
      if (!m) throw new AppError('NOT_FOUND');
      if (m.status !== 'active' || m.remaining_credits < credits) {
        throw new AppError('RULE_VIOLATION', {
          details: [
            { field: 'credits', issue: 'Membership inactive or insufficient credits (BR-058).' },
          ],
        });
      }
      const next = m.remaining_credits - credits;
      await client.query(
        `UPDATE crm.client_memberships SET remaining_credits = $3 WHERE tenant_id = $1 AND id = $2`,
        [actor.tenantId, membershipId, next],
      );
      await client.query(
        `INSERT INTO crm.client_membership_usages (tenant_id, membership_id, appointment_id, credits_used)
         VALUES ($1, $2, $3, $4)`,
        [actor.tenantId, membershipId, appointmentId ?? null, credits],
      );
      return { remainingCredits: next };
    },
  );
}

/**
 * Cancels a client membership while strictly preserving immutable historical consumptions (BR-058).
 */
export async function cancelClientMembership(
  pool: Pool,
  actor: VerifiedActorContext,
  membershipId: string,
): Promise<{ readonly status: 'cancelled' }> {
  assertAuthorized(actor, { action: 'loyalty.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query(
        `UPDATE crm.client_memberships SET status = 'cancelled', valid_to = now()
         WHERE tenant_id = $1 AND id = $2`,
        [actor.tenantId, membershipId],
      );
      if ((res.rowCount ?? 0) === 0) throw new AppError('NOT_FOUND');
      return { status: 'cancelled' };
    },
  );
}
