import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import { SUPPORTED_CURRENCIES, type CurrencyCode } from '@/shared/kernel/money';
import { assertBalancedJournalLines } from '../domain/ledger';

export const postJournalEntrySchema = z.object({
  branchId: z.string().uuid().optional(),
  sourceType: z.string().trim().min(2).max(60),
  sourceId: z.string().trim().min(1).max(128),
  description: z.string().trim().min(2).max(240),
  currency: z.enum(SUPPORTED_CURRENCIES),
  lines: z
    .array(
      z.object({
        accountCode: z.string().regex(/^[a-z0-9][a-z0-9_.-]{1,49}$/),
        side: z.enum(['debit', 'credit']),
        amountMinor: z.number().int().positive(),
        currency: z.enum(SUPPORTED_CURRENCIES),
      }),
    )
    .min(2),
});

export type PostJournalEntryInput = z.infer<typeof postJournalEntrySchema>;

export interface FinanceAuditMeta {
  readonly requestId: RequestId;
  readonly idempotencyKey?: string;
  readonly clientIp?: string | null;
}

/**
 * Posts an immutable, balanced double-entry journal entry deduplicated by idempotency key (BR-040, FIN-003).
 */
export async function postJournalEntry(
  pool: Pool,
  actor: VerifiedActorContext,
  input: PostJournalEntryInput,
  meta: FinanceAuditMeta,
): Promise<{
  readonly entryId: string;
  readonly totalMinor: number;
  readonly currency: CurrencyCode;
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

  const { totalDebitsMinor } = assertBalancedJournalLines(input.currency, input.lines);

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM finance.journal_entries WHERE idempotency_key = $1`,
        [meta.idempotencyKey],
      );
      if (existing.rows[0]) {
        return {
          entryId: existing.rows[0].id,
          totalMinor: totalDebitsMinor,
          currency: input.currency,
          replayed: true,
        };
      }

      const entryRes = await client.query<{ id: string }>(
        `INSERT INTO finance.journal_entries (
           tenant_id, branch_id, source_type, source_id, idempotency_key,
           description, currency, created_by_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id`,
        [
          actor.tenantId,
          input.branchId ?? null,
          input.sourceType,
          input.sourceId,
          meta.idempotencyKey,
          input.description,
          input.currency,
          actor.userId,
        ],
      );

      const entryId = entryRes.rows[0]?.id;
      if (!entryId) {
        throw new AppError('INTERNAL_ERROR');
      }

      for (const line of input.lines) {
        await client.query(
          `INSERT INTO finance.journal_lines (
             tenant_id, journal_entry_id, account_code, side, amount_minor, currency
           )
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [actor.tenantId, entryId, line.accountCode, line.side, line.amountMinor, line.currency],
        );
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'finance.journal_entry.posted',
        targetType: 'journal_entry',
        targetId: entryId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          sourceType: input.sourceType,
          sourceId: input.sourceId,
          totalMinor: totalDebitsMinor,
        },
      });

      return {
        entryId,
        totalMinor: totalDebitsMinor,
        currency: input.currency,
        replayed: false,
      };
    },
  );
}

/**
 * Posts a compensating reversal entry swapping debits and credits without mutating the original (BR-040, SEC-012).
 */
export async function reverseJournalEntry(
  pool: Pool,
  actor: VerifiedActorContext,
  originalEntryId: string,
  reason: string,
  meta: FinanceAuditMeta,
): Promise<{ readonly reversalEntryId: string }> {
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
      const origRes = await client.query<{
        id: string;
        branch_id: string | null;
        currency: CurrencyCode;
        source_type: string;
        source_id: string;
      }>(
        `SELECT id, branch_id, currency, source_type, source_id
         FROM finance.journal_entries
         WHERE id = $1`,
        [originalEntryId],
      );
      const orig = origRes.rows[0];
      if (!orig) {
        throw new AppError('NOT_FOUND');
      }

      const linesRes = await client.query<{
        account_code: string;
        side: 'debit' | 'credit';
        amount_minor: string;
        currency: CurrencyCode;
      }>(
        `SELECT account_code, side, amount_minor::text, currency
         FROM finance.journal_lines
         WHERE journal_entry_id = $1`,
        [originalEntryId],
      );

      const revRes = await client.query<{ id: string }>(
        `INSERT INTO finance.journal_entries (
           tenant_id, branch_id, source_type, source_id, idempotency_key,
           description, currency, reverses_entry_id, created_by_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          actor.tenantId,
          orig.branch_id,
          `${orig.source_type}_reversal`,
          orig.source_id,
          meta.idempotencyKey,
          `Reverso: ${reason}`,
          orig.currency,
          originalEntryId,
          actor.userId,
        ],
      );
      const reversalEntryId = revRes.rows[0]?.id;
      if (!reversalEntryId) {
        throw new AppError('INTERNAL_ERROR');
      }

      for (const line of linesRes.rows) {
        const flippedSide = line.side === 'debit' ? 'credit' : 'debit';
        await client.query(
          `INSERT INTO finance.journal_lines (
             tenant_id, journal_entry_id, account_code, side, amount_minor, currency
           )
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            actor.tenantId,
            reversalEntryId,
            line.account_code,
            flippedSide,
            line.amount_minor,
            line.currency,
          ],
        );
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'finance.journal_entry.reversed',
        targetType: 'journal_entry',
        targetId: reversalEntryId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { reversesEntryId: originalEntryId, reason },
      });

      return { reversalEntryId };
    },
  );
}
