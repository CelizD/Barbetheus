import type { PoolClient } from 'pg';
import { AppError } from '@/shared/http/errors';
import type { CurrencyCode } from '@/shared/kernel/money';
import { assertBalancedJournalLines, type JournalLineInput } from '../domain/ledger';

type Context = { tenantId: string; branchId: string; userId: string; currency: CurrencyCode };
async function post(
  client: PoolClient,
  ctx: Context,
  source: string,
  id: string,
  description: string,
  lines: readonly JournalLineInput[],
) {
  assertBalancedJournalLines(ctx.currency, lines);
  const result = await client.query<{ id: string }>(
    `INSERT INTO finance.journal_entries(tenant_id,branch_id,source_type,source_id,idempotency_key,description,currency,created_by_user_id)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [
      ctx.tenantId,
      ctx.branchId,
      source,
      id,
      source + ':' + id,
      description,
      ctx.currency,
      ctx.userId,
    ],
  );
  const entry = result.rows[0]?.id;
  if (!entry) throw new AppError('INTERNAL_ERROR');
  for (const line of lines)
    await client.query(
      'INSERT INTO finance.journal_lines(tenant_id,journal_entry_id,account_code,side,amount_minor,currency) VALUES($1,$2,$3,$4,$5,$6)',
      [ctx.tenantId, entry, line.accountCode, line.side, line.amountMinor, line.currency],
    );
}
/** An advance is a liability, not recognized revenue. Provider cash is not drawer cash. */
export async function postDepositReceivedJournal(
  client: PoolClient,
  ctx: Context,
  orderId: string,
  amount: number,
) {
  await post(
    client,
    ctx,
    'booking.deposit.received',
    orderId,
    'Anticipo de cita recibido por Stripe',
    [
      {
        accountCode: 'asset.processor_receivable',
        side: 'debit',
        amountMinor: amount,
        currency: ctx.currency,
      },
      {
        accountCode: 'liability.booking_deposit',
        side: 'credit',
        amountMinor: amount,
        currency: ctx.currency,
      },
    ],
  );
}
export async function postDepositRefundedJournal(
  client: PoolClient,
  ctx: Context,
  orderId: string,
  amount: number,
) {
  await post(
    client,
    ctx,
    'booking.deposit.refunded',
    orderId,
    'Devolución de anticipo verificada por Stripe',
    [
      {
        accountCode: 'liability.booking_deposit',
        side: 'debit',
        amountMinor: amount,
        currency: ctx.currency,
      },
      {
        accountCode: 'asset.processor_receivable',
        side: 'credit',
        amountMinor: amount,
        currency: ctx.currency,
      },
    ],
  );
}
/** Posts recognized revenue exactly once, on final settlement of a sale with an applied deposit. */
export async function postDepositSaleJournal(
  client: PoolClient,
  ctx: Context,
  saleId: string,
  total: number,
  tax: number,
  tip: number,
) {
  const { rows } = await client.query<{
    method: string;
    amount_minor: string;
    tip_minor: string;
    currency: CurrencyCode;
  }>(
    "SELECT method,amount_minor::text,tip_minor::text,currency FROM sales.payments WHERE tenant_id=$1 AND sale_id=$2 AND status='captured'",
    [ctx.tenantId, saleId],
  );
  const debits: Record<string, number> = {};
  const accounts: Record<string, string> = {
    deposit_credit: 'liability.booking_deposit',
    cash: 'asset.cash',
    transfer: 'asset.bank',
    card_tokenized: 'asset.processor_receivable',
    gift_card: 'liability.gift_card',
    credit: 'asset.customer_receivable',
  };
  let amount = 0,
    tips = 0;
  for (const row of rows) {
    const value = Number(row.amount_minor),
      gratuity = Number(row.tip_minor);
    const account = accounts[row.method];
    if (
      !account ||
      row.currency !== ctx.currency ||
      !Number.isSafeInteger(value) ||
      value <= 0 ||
      !Number.isSafeInteger(gratuity) ||
      gratuity < 0
    )
      throw new AppError('RULE_VIOLATION');
    debits[account] = (debits[account] ?? 0) + value + gratuity;
    amount += value;
    tips += gratuity;
  }
  if (
    !debits['liability.booking_deposit'] ||
    amount !== total ||
    tips !== tip ||
    tax < 0 ||
    tax > total
  )
    throw new AppError('RULE_VIOLATION');
  const lines: JournalLineInput[] = Object.entries(debits).map(([accountCode, amountMinor]) => ({
    accountCode,
    amountMinor,
    side: 'debit',
    currency: ctx.currency,
  }));
  if (total - tax > 0)
    lines.push({
      accountCode: 'revenue.services_and_products',
      side: 'credit',
      amountMinor: total - tax,
      currency: ctx.currency,
    });
  if (tax > 0)
    lines.push({
      accountCode: 'liability.tax_payable',
      side: 'credit',
      amountMinor: tax,
      currency: ctx.currency,
    });
  if (tip > 0)
    lines.push({
      accountCode: 'liability.tips_payable',
      side: 'credit',
      amountMinor: tip,
      currency: ctx.currency,
    });
  await post(client, ctx, 'sale.paid', saleId, 'Venta con anticipo aplicado', lines);
}
