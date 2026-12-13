import type { Pool } from 'pg';
import type { ConnectCountry, ConnectProvider } from '@/adapters/stripe/connect';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import {
  assertAuthorized,
  assertInteractiveSession,
  assertStepUp,
  type VerifiedActorContext,
} from '@/modules/iam';
import { recordAuditEvent } from '@/modules/audit';
import type { RequestId } from '@/shared/kernel/ids';
import { AppError } from '@/shared/http/errors';

type Row = {
  stripe_account_id: string | null;
  operation_id: string;
  country: ConnectCountry;
  livemode: boolean;
  created_at: Date;
};
export type ConnectStatus = {
  state:
    | 'not_configured'
    | 'not_linked'
    | 'onboarding'
    | 'ready'
    | 'unavailable'
    | 'reconciliation_required';
  country: ConnectCountry | null;
  livemode: boolean | null;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  onlineDepositsEnabled: false;
};
function authorize(actor: VerifiedActorContext, write = false) {
  assertInteractiveSession(actor);
  if (actor.role !== 'owner' || actor.customRoleCode) throw new AppError('FORBIDDEN');
  assertAuthorized(actor, { action: 'tenant.manage', tenantId: actor.tenantId });
  if (write) assertStepUp(actor);
}
const initial = (state: ConnectStatus['state'], row?: Row | null): ConnectStatus => ({
  state,
  country: row?.country ?? null,
  livemode: row?.livemode ?? null,
  chargesEnabled: false,
  payoutsEnabled: false,
  onlineDepositsEnabled: false,
});
const context = (actor: VerifiedActorContext) => ({
  tenantId: actor.tenantId,
  userId: actor.userId,
});
const fields = 'stripe_account_id,operation_id,country,livemode,created_at';
const operationFresh = (row: Row) => Date.now() - row.created_at.getTime() < 23 * 3600_000;
export async function getConnectStatus(
  pool: Pool,
  actor: VerifiedActorContext,
  provider: ConnectProvider | null,
): Promise<ConnectStatus> {
  authorize(actor);
  if (!provider) return initial('not_configured');
  const row = await withTenantTransaction(
    pool,
    context(actor),
    async (c) =>
      (
        await c.query<Row>(
          'SELECT ' + fields + ' FROM core.stripe_connect_accounts WHERE tenant_id=$1',
          [actor.tenantId],
        )
      ).rows[0],
  );
  if (!row) return initial('not_linked');
  if (row.livemode !== provider.livemode) return initial('unavailable', row);
  if (!row.stripe_account_id)
    return initial(operationFresh(row) ? 'onboarding' : 'reconciliation_required', row);
  try {
    const a = await provider.retrieveAccount(row.stripe_account_id);
    if (a.id !== row.stripe_account_id || a.country !== row.country)
      return initial('unavailable', row);
    return {
      ...initial(
        a.detailsSubmitted && a.cardPaymentsActive && a.chargesEnabled && a.payoutsEnabled
          ? 'ready'
          : 'onboarding',
        row,
      ),
      chargesEnabled: a.chargesEnabled,
      payoutsEnabled: a.payoutsEnabled,
    };
  } catch {
    return initial('unavailable', row);
  }
}
export async function startConnectOnboarding(
  pool: Pool,
  actor: VerifiedActorContext,
  country: ConnectCountry,
  provider: ConnectProvider | null,
  requestId: RequestId,
) {
  authorize(actor, true);
  if (!provider) throw new AppError('SERVICE_UNAVAILABLE');
  // Persist an idempotent intent before Stripe. An unresolved intent is never recreated
  // after Stripe's idempotency window; the operator must reconcile it.
  const row = await withTenantTransaction(pool, context(actor), async (client) => {
    await client.query(
      'INSERT INTO core.stripe_connect_accounts(tenant_id,country,livemode) VALUES($1,$2,$3) ON CONFLICT(tenant_id) DO NOTHING',
      [actor.tenantId, country, provider.livemode],
    );
    const result = await client.query<Row>(
      'SELECT ' + fields + ' FROM core.stripe_connect_accounts WHERE tenant_id=$1 FOR UPDATE',
      [actor.tenantId],
    );
    const r = result.rows[0];
    if (
      !r ||
      r.country !== country ||
      r.livemode !== provider.livemode ||
      (!r.stripe_account_id && !operationFresh(r))
    )
      throw new AppError('CONFLICT');
    return r;
  });
  let accountId = row.stripe_account_id;
  if (!accountId) {
    const account = await provider.createAccount({
      tenantId: actor.tenantId,
      country: row.country,
      idempotencyKey: 'bt-connect-' + row.operation_id,
    });
    if (account.country !== row.country) throw new AppError('SERVICE_UNAVAILABLE');
    accountId = account.id;
    await withTenantTransaction(pool, context(actor), async (client) => {
      const updated = await client.query(
        'UPDATE core.stripe_connect_accounts SET stripe_account_id=$3,linked_at=now() WHERE tenant_id=$1 AND operation_id=$2 AND stripe_account_id IS NULL RETURNING tenant_id',
        [actor.tenantId, row.operation_id, account.id],
      );
      if (updated.rowCount !== 1) {
        const current = (
          await client.query<Row>(
            'SELECT ' + fields + ' FROM core.stripe_connect_accounts WHERE tenant_id=$1',
            [actor.tenantId],
          )
        ).rows[0];
        if (!current || current.stripe_account_id !== account.id) throw new AppError('CONFLICT');
        return;
      }
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'booking.stripe_connect.linked',
        targetType: 'tenant',
        targetId: actor.tenantId,
        outcome: 'success',
        requestId,
        clientIp: null,
        metadata: { country: row.country, livemode: row.livemode },
      });
    });
  } else {
    const existing = await provider.retrieveAccount(accountId);
    if (existing.id !== accountId || existing.country !== row.country)
      throw new AppError('CONFLICT');
  }
  // Never persist, log, or accept account links from the client.
  return provider.onboardingLink(accountId);
}
