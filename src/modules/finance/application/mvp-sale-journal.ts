import type { PoolClient } from 'pg';
import { AppError } from '@/shared/http/errors';
import type { CurrencyCode } from '@/shared/kernel/money';
import type { VerifiedActorContext } from '@/modules/iam';
import {
  assertBalancedJournalLines,
  buildSalePaidJournalLines,
  type JournalLineInput,
} from '../domain/ledger';

/** Append the canonical journal in the same transaction as the sale and payment. */
export async function postMvpSaleJournal(
  client: PoolClient,
  actor: VerifiedActorContext,
  input: {
    branchId: string;
    saleId: string;
    method: 'cash' | 'card_tokenized' | 'transfer';
    currency: CurrencyCode;
    totalMinor: number;
    tipMinor: number;
  },
) {
  const lines: readonly JournalLineInput[] = buildSalePaidJournalLines({
    currency: input.currency,
    paymentMethod: input.method,
    netRevenueMinor: input.totalMinor,
    taxMinor: 0,
    tipMinor: input.tipMinor,
  }).map((line) =>
    input.method === 'transfer' && line.side === 'debit'
      ? { ...line, accountCode: 'asset.bank' }
      : line,
  );
  assertBalancedJournalLines(input.currency, lines);
  const entry = await client.query<{ id: string }>(
    `INSERT INTO finance.journal_entries(tenant_id,branch_id,source_type,source_id,idempotency_key,description,currency,created_by_user_id)
    VALUES($1,$2,'sale.paid',$3,$4,'Cobro de cita MVP',$5,$6) RETURNING id`,
    [
      actor.tenantId,
      input.branchId,
      input.saleId,
      'mvp-sale:' + input.saleId,
      input.currency,
      actor.userId,
    ],
  );
  const id = entry.rows[0]?.id;
  if (!id) throw new AppError('INTERNAL_ERROR');
  for (const line of lines)
    await client.query(
      `INSERT INTO finance.journal_lines(tenant_id,journal_entry_id,account_code,side,amount_minor,currency)
    VALUES($1,$2,$3,$4,$5,$6)`,
      [actor.tenantId, id, line.accountCode, line.side, line.amountMinor, line.currency],
    );
  return id;
}
