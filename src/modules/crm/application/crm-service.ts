import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import { SystemClock, type Clock } from '@/shared/kernel/time';
import { maskCustomerForRole, type RawCustomerRecord } from '../domain/privacy';

export const createCustomerSchema = z.object({
  fullName: z.string().trim().min(1).max(120),
  email: z.string().trim().email().optional(),
  phone: z.string().trim().min(7).max(24).optional(),
  marketingOptIn: z.boolean().default(false),
  transactionalEmailOptIn: z.boolean().default(true),
  evidenceSource: z.string().trim().min(2).max(80).default('reception_intake'),
});

export const updateConsentSchema = z.object({
  channel: z.enum(['email', 'whatsapp', 'sms']),
  purpose: z.enum(['transactional', 'marketing']),
  granted: z.boolean(),
  evidenceSource: z.string().trim().min(2).max(80),
});

export const applyLoyaltyPointsSchema = z.object({
  txType: z.enum(['earn', 'redeem', 'reversal', 'adjustment']),
  points: z.number().int().positive(),
  reason: z.string().trim().min(2).max(240),
  referenceType: z.string().trim().max(40).optional(),
  referenceId: z.string().trim().max(80).optional(),
});

export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;
export type UpdateConsentInput = z.infer<typeof updateConsentSchema>;
export type ApplyLoyaltyPointsInput = z.infer<typeof applyLoyaltyPointsSchema>;

export interface CrmAuditMeta {
  readonly requestId: RequestId;
  readonly clientIp?: string | null;
  readonly idempotencyKey?: string;
}

export interface CustomerExportBundle {
  readonly customer: RawCustomerRecord;
  readonly retention?: {
    readonly intervalDays: number | null;
    readonly followups: readonly {
      appointmentId: string;
      state: string;
      snoozedUntil: string | null;
      updatedAt: string;
    }[];
  };
  readonly consents: readonly {
    readonly channel: string;
    readonly purpose: string;
    readonly granted: boolean;
    readonly evidenceSource: string;
    readonly updatedAt: string;
  }[];
  readonly notes: readonly {
    readonly id: string;
    readonly purpose: string;
    readonly visibility: string;
    readonly body: string;
    readonly createdAt: string;
  }[];
  readonly loyaltyTransactions: readonly {
    readonly id: string;
    readonly txType: string;
    readonly pointsDelta: number;
    readonly reason: string;
    readonly createdAt: string;
  }[];
}

export async function searchCustomers(
  pool: Pool,
  actor: VerifiedActorContext,
  options: { readonly query?: string; readonly limit?: number } = {},
): Promise<readonly RawCustomerRecord[]> {
  assertAuthorized(actor, { action: 'customer.read', tenantId: actor.tenantId });

  const limit = Math.min(Math.max(options.limit ?? 20, 1), 50);
  const q = options.query?.trim();

  const rows = await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const sql = q
        ? `SELECT c.id, c.tenant_id, c.full_name, c.email, c.phone, c.status,
                  COALESCE(la.points_balance, 0) AS points_balance, c.created_at
           FROM crm.customers c
           LEFT JOIN crm.loyalty_accounts la
             ON la.tenant_id = c.tenant_id AND la.customer_id = c.id
           WHERE c.deleted_at IS NULL
             AND (c.full_name ILIKE $1 OR c.email ILIKE $1 OR c.phone ILIKE $1)
           ORDER BY c.created_at DESC, c.id DESC
           LIMIT $2`
        : `SELECT c.id, c.tenant_id, c.full_name, c.email, c.phone, c.status,
                  COALESCE(la.points_balance, 0) AS points_balance, c.created_at
           FROM crm.customers c
           LEFT JOIN crm.loyalty_accounts la
             ON la.tenant_id = c.tenant_id AND la.customer_id = c.id
           WHERE c.deleted_at IS NULL
           ORDER BY c.created_at DESC, c.id DESC
           LIMIT $1`;

      const params = q ? [`%${q}%`, limit] : [limit];
      const res = await client.query<{
        id: string;
        tenant_id: string;
        full_name: string;
        email: string | null;
        phone: string | null;
        status: 'active' | 'merged' | 'anonymized';
        points_balance: number;
        created_at: Date;
      }>(sql, params);
      return res.rows;
    },
  );

  return rows.map((row) =>
    maskCustomerForRole(
      {
        id: row.id,
        tenantId: row.tenant_id,
        fullName: row.full_name,
        email: row.email,
        phone: row.phone,
        status: row.status,
        pointsBalance: row.points_balance,
        createdAt: row.created_at.toISOString(),
      },
      actor.role,
    ),
  );
}

export async function createCustomer(
  pool: Pool,
  actor: VerifiedActorContext,
  input: CreateCustomerInput,
  meta: CrmAuditMeta,
): Promise<RawCustomerRecord> {
  assertAuthorized(actor, { action: 'customer.write', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const inserted = await client.query<{
        id: string;
        tenant_id: string;
        full_name: string;
        email: string | null;
        phone: string | null;
        status: 'active' | 'merged' | 'anonymized';
        created_at: Date;
      }>(
        `INSERT INTO crm.customers (tenant_id, full_name, email, phone)
         VALUES ($1, $2, $3, $4)
         RETURNING id, tenant_id, full_name, email, phone, status, created_at`,
        [actor.tenantId, input.fullName, input.email ?? null, input.phone ?? null],
      );

      const row = inserted.rows[0];
      if (!row) {
        throw new AppError('INTERNAL_ERROR');
      }

      await client.query(
        `INSERT INTO crm.loyalty_accounts (tenant_id, customer_id, points_balance)
         VALUES ($1, $2, 0)`,
        [actor.tenantId, row.id],
      );

      // Independent transactional vs marketing consents (BR-022, SEC-008)
      await client.query(
        `INSERT INTO crm.consents (tenant_id, customer_id, channel, purpose, granted, evidence_source, updated_by_user_id)
         VALUES
           ($1, $2, 'email', 'transactional', $3, $5, $6),
           ($1, $2, 'email', 'marketing', $4, $5, $6)`,
        [
          actor.tenantId,
          row.id,
          input.transactionalEmailOptIn,
          input.marketingOptIn,
          input.evidenceSource,
          actor.userId,
        ],
      );

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'crm.customer.created',
        targetType: 'customer',
        targetId: row.id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { marketingOptIn: input.marketingOptIn },
      });

      return {
        id: row.id,
        tenantId: row.tenant_id,
        fullName: row.full_name,
        email: row.email,
        phone: row.phone,
        status: row.status,
        pointsBalance: 0,
        createdAt: row.created_at.toISOString(),
      };
    },
  );
}

/**
 * Updates consent for a single (channel, purpose) pair without altering others (BR-022, SEC-008).
 */
export async function updateConsent(
  pool: Pool,
  actor: VerifiedActorContext,
  customerId: string,
  input: UpdateConsentInput,
  meta: CrmAuditMeta,
): Promise<{
  readonly customerId: string;
  readonly channel: string;
  readonly purpose: string;
  readonly granted: boolean;
}> {
  assertAuthorized(actor, { action: 'customer.write', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const exists = await client.query('SELECT id FROM crm.customers WHERE id = $1 FOR UPDATE', [
        customerId,
      ]);
      if ((exists.rowCount ?? 0) === 0) {
        throw new AppError('NOT_FOUND');
      }

      await client.query(
        `INSERT INTO crm.consents (tenant_id, customer_id, channel, purpose, granted, evidence_source, updated_by_user_id, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now())
         ON CONFLICT (tenant_id, customer_id, channel, purpose) DO UPDATE
         SET granted = EXCLUDED.granted,
             evidence_source = EXCLUDED.evidence_source,
             updated_by_user_id = EXCLUDED.updated_by_user_id,
             updated_at = now()`,
        [
          actor.tenantId,
          customerId,
          input.channel,
          input.purpose,
          input.granted,
          input.evidenceSource,
          actor.userId,
        ],
      );

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'crm.consent.updated',
        targetType: 'customer',
        targetId: customerId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          channel: input.channel,
          purpose: input.purpose,
          granted: input.granted,
        },
      });

      return {
        customerId,
        channel: input.channel,
        purpose: input.purpose,
        granted: input.granted,
      };
    },
  );
}

/**
 * Subject data export requiring customer.export + MFA + recent reauth (BR-023, SEC-009).
 */
export async function exportCustomerData(
  pool: Pool,
  actor: VerifiedActorContext,
  customerId: string,
  meta: CrmAuditMeta,
  clock: Clock = new SystemClock(),
): Promise<CustomerExportBundle> {
  assertAuthorized(actor, { action: 'customer.export', tenantId: actor.tenantId }, clock);

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const custRes = await client.query<{
        id: string;
        tenant_id: string;
        full_name: string;
        email: string | null;
        phone: string | null;
        status: 'active' | 'merged' | 'anonymized';
        points_balance: number;
        created_at: Date;
      }>(
        `SELECT c.id, c.tenant_id, c.full_name, c.email, c.phone, c.status,
                COALESCE(la.points_balance, 0) AS points_balance, c.created_at
         FROM crm.customers c
         LEFT JOIN crm.loyalty_accounts la
           ON la.tenant_id = c.tenant_id AND la.customer_id = c.id
         WHERE c.id = $1`,
        [customerId],
      );

      const cust = custRes.rows[0];
      if (!cust) {
        throw new AppError('NOT_FOUND');
      }

      const consentsRes = await client.query<{
        channel: string;
        purpose: string;
        granted: boolean;
        evidence_source: string;
        updated_at: Date;
      }>(
        `SELECT channel, purpose, granted, evidence_source, updated_at
         FROM crm.consents WHERE customer_id = $1 ORDER BY channel, purpose`,
        [customerId],
      );

      const notesRes = await client.query<{
        id: string;
        purpose: string;
        visibility: string;
        body: string;
        created_at: Date;
      }>(
        `SELECT id, purpose, visibility, body, created_at
         FROM crm.notes WHERE customer_id = $1 ORDER BY created_at DESC`,
        [customerId],
      );

      const txRes = await client.query<{
        id: string;
        tx_type: string;
        points_delta: number;
        reason: string;
        created_at: Date;
      }>(
        `SELECT id, tx_type, points_delta, reason, created_at
         FROM crm.loyalty_transactions WHERE customer_id = $1 ORDER BY created_at DESC`,
        [customerId],
      );

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'crm.customer.exported',
        targetType: 'customer',
        targetId: customerId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
      });

      const retentionPresent = (
        await client.query<{ present: boolean }>(
          "SELECT to_regclass('crm.retention_followups') IS NOT NULL AS present",
        )
      ).rows[0]?.present;
      const retention = retentionPresent
        ? {
            intervalDays:
              (
                await client.query<{ retention_interval_days: number | null }>(
                  'SELECT retention_interval_days FROM crm.customers WHERE tenant_id=$1 AND id=$2',
                  [actor.tenantId, customerId],
                )
              ).rows[0]?.retention_interval_days ?? null,
            followups: (
              await client.query<{
                appointmentId: string;
                state: string;
                snoozedUntil: Date | null;
                updatedAt: Date;
              }>(
                'SELECT appointment_id AS "appointmentId",state,snoozed_until AS "snoozedUntil",updated_at AS "updatedAt" FROM crm.retention_followups WHERE tenant_id=$1 AND customer_id=$2 ORDER BY updated_at DESC',
                [actor.tenantId, customerId],
              )
            ).rows.map((row) => ({
              ...row,
              snoozedUntil: row.snoozedUntil?.toISOString() ?? null,
              updatedAt: row.updatedAt.toISOString(),
            })),
          }
        : undefined;

      return {
        ...(retention ? { retention } : {}),
        customer: {
          id: cust.id,
          tenantId: cust.tenant_id,
          fullName: cust.full_name,
          email: cust.email,
          phone: cust.phone,
          status: cust.status,
          pointsBalance: cust.points_balance,
          createdAt: cust.created_at.toISOString(),
        },
        consents: consentsRes.rows.map((r) => ({
          channel: r.channel,
          purpose: r.purpose,
          granted: r.granted,
          evidenceSource: r.evidence_source,
          updatedAt: r.updated_at.toISOString(),
        })),
        notes: notesRes.rows.map((r) => ({
          id: r.id,
          purpose: r.purpose,
          visibility: r.visibility,
          body: r.body,
          createdAt: r.created_at.toISOString(),
        })),
        loyaltyTransactions: txRes.rows.map((r) => ({
          id: r.id,
          txType: r.tx_type,
          pointsDelta: r.points_delta,
          reason: r.reason,
          createdAt: r.created_at.toISOString(),
        })),
      };
    },
  );
}

/**
 * Idempotent, audited customer anonymization preserving financial/loyalty aggregates (BR-023, SEC-009).
 */
export async function anonymizeCustomer(
  pool: Pool,
  actor: VerifiedActorContext,
  customerId: string,
  meta: CrmAuditMeta,
  clock: Clock = new SystemClock(),
): Promise<{
  readonly customerId: string;
  readonly status: 'anonymized';
  readonly alreadyAnonymized: boolean;
}> {
  assertAuthorized(actor, { action: 'customer.export', tenantId: actor.tenantId }, clock);

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const custRes = await client.query<{ status: string }>(
        `SELECT status FROM crm.customers WHERE id = $1 FOR UPDATE`,
        [customerId],
      );
      const existing = custRes.rows[0];
      if (!existing) {
        throw new AppError('NOT_FOUND');
      }

      if (existing.status === 'anonymized') {
        return { customerId, status: 'anonymized', alreadyAnonymized: true };
      }

      await client.query(
        `UPDATE crm.customers
         SET full_name = 'ANONYMIZED',
             email = NULL,
             phone = NULL,
             status = 'anonymized',
             anonymized_at = $2::timestamptz
         WHERE id = $1`,
        [customerId, clock.now().toISOString()],
      );

      // Purge free-text personal notes and revoke all marketing consents
      await client.query(`DELETE FROM crm.notes WHERE customer_id = $1`, [customerId]);
      await client.query(
        `UPDATE crm.consents
         SET granted = false,
             evidence_source = 'subject_anonymization',
             updated_by_user_id = $2,
             updated_at = $3::timestamptz
         WHERE customer_id = $1 AND purpose = 'marketing'`,
        [customerId, actor.userId, clock.now().toISOString()],
      );

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'crm.customer.anonymized',
        targetType: 'customer',
        targetId: customerId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
      });

      return { customerId, status: 'anonymized', alreadyAnonymized: false };
    },
  );
}

/**
 * Atomic, idempotent loyalty points earn/redeem/reversal preventing negative balances (FR-012, BR-054, BR-055).
 */
export async function applyLoyaltyPoints(
  pool: Pool,
  actor: VerifiedActorContext,
  customerId: string,
  input: ApplyLoyaltyPointsInput,
  meta: CrmAuditMeta,
): Promise<{
  readonly transactionId: string;
  readonly pointsBalance: number;
  readonly replayed: boolean;
}> {
  assertAuthorized(actor, { action: 'loyalty.manage', tenantId: actor.tenantId });

  if (!meta.idempotencyKey || meta.idempotencyKey.length < 8) {
    throw new AppError('VALIDATION_ERROR', {
      details: [
        {
          field: 'Idempotency-Key',
          issue: 'Header Idempotency-Key (8-128 chars) is required for loyalty mutations.',
        },
      ],
    });
  }

  const delta =
    input.txType === 'redeem' || input.txType === 'reversal' ? -input.points : input.points;

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      // 1. Idempotency check
      const existingTx = await client.query<{ id: string }>(
        `SELECT id FROM crm.loyalty_transactions WHERE idempotency_key = $1`,
        [meta.idempotencyKey],
      );
      if (existingTx.rows[0]) {
        const acct = await client.query<{ points_balance: number }>(
          `SELECT points_balance FROM crm.loyalty_accounts WHERE customer_id = $1`,
          [customerId],
        );
        return {
          transactionId: existingTx.rows[0].id,
          pointsBalance: acct.rows[0]?.points_balance ?? 0,
          replayed: true,
        };
      }

      // 2. Lock loyalty account row atomically (BR-055)
      const acctRes = await client.query<{ points_balance: number }>(
        `SELECT points_balance FROM crm.loyalty_accounts WHERE customer_id = $1 FOR UPDATE`,
        [customerId],
      );
      const acct = acctRes.rows[0];
      if (!acct) {
        throw new AppError('NOT_FOUND');
      }

      const nextBalance = acct.points_balance + delta;
      if (nextBalance < 0) {
        throw new AppError('RULE_VIOLATION', {
          details: [
            {
              field: 'points',
              issue:
                'Insufficient loyalty points balance; negative balance is prohibited (BR-055).',
            },
          ],
        });
      }

      await client.query(
        `UPDATE crm.loyalty_accounts SET points_balance = $1 WHERE customer_id = $2`,
        [nextBalance, customerId],
      );

      const txRes = await client.query<{ id: string }>(
        `INSERT INTO crm.loyalty_transactions (
           tenant_id, customer_id, tx_type, points_delta, idempotency_key,
           reason, reference_type, reference_id, created_by_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          actor.tenantId,
          customerId,
          input.txType,
          delta,
          meta.idempotencyKey,
          input.reason,
          input.referenceType ?? null,
          input.referenceId ?? null,
          actor.userId,
        ],
      );

      const transactionId = txRes.rows[0]?.id;
      if (!transactionId) {
        throw new AppError('INTERNAL_ERROR');
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: `crm.loyalty.${input.txType}`,
        targetType: 'customer',
        targetId: customerId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { pointsDelta: delta, nextBalance },
      });

      return {
        transactionId,
        pointsBalance: nextBalance,
        replayed: false,
      };
    },
  );
}
