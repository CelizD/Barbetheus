import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import type { ResendMessagingAdapter } from '@/adapters/resend/client';
import { hashStaffPassword, verifyStaffPassword } from '@/modules/iam';
import { replaceBookingWhatsApp } from '@/modules/messaging';
import { recordAuditEvent } from '@/modules/audit';
import { getServerEnv } from '@/shared/config/env';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import { parseTenantId, parseUserId, type TenantId, type RequestId } from '@/shared/kernel/ids';

const guestUserId = parseUserId('00000000-0000-4000-8000-000000000001');
const randomToken = () => randomBytes(32).toString('base64url');
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const emailHash = (tenant: TenantId, email: string) =>
  createHmac('sha256', getServerEnv().TENANT_HASH_SALT)
    .update('portal-email:' + tenant + ':' + email)
    .digest('hex');
const validToken = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);
type Access = { customer_id: string | null; email_hash: string };
export type CustomerAppointment = {
  id: string;
  folio: string;
  branch: string;
  timeZone: string;
  services: string[];
  status: string;
  startAt: string;
  endAt: string;
  canCancel: boolean;
  canCheckIn: boolean;
  canReview?: boolean;
};
export async function resolveCustomerPortal(pool: Pool, slug: string): Promise<TenantId> {
  if (
    resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'legacy' ||
    !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug)
  )
    throw new AppError('NOT_FOUND');
  const id = await withUnscopedAppTransaction(
    pool,
    async (client) =>
      (
        await client.query<{ id: string | null }>('SELECT core.resolve_customer_portal($1) AS id', [
          slug,
        ])
      ).rows[0]?.id,
  );
  if (!id) throw new AppError('NOT_FOUND');
  return parseTenantId(id);
}
const ctx = (tenantId: TenantId) => ({ tenantId, userId: guestUserId });
async function budget(
  pool: Pool,
  tenantId: TenantId,
  namespace: string,
  keys: { key: string; limit: number }[],
) {
  const allowed = await withTenantTransaction(pool, ctx(tenantId), async (client) => {
    for (const item of keys) {
      const key = createHmac('sha256', getServerEnv().TENANT_HASH_SALT)
        .update('portal:' + namespace + ':' + item.key)
        .digest('hex');
      const result = await client.query(
        `INSERT INTO booking.public_rate_buckets(tenant_id,key_hash,window_start,hits)
        VALUES($1,$2,date_trunc('hour',now()),1)
        ON CONFLICT(tenant_id,key_hash,window_start) DO UPDATE SET hits=booking.public_rate_buckets.hits+1
        WHERE booking.public_rate_buckets.hits<$3 RETURNING hits`,
        [tenantId, key, item.limit],
      );
      if (result.rowCount !== 1) return false;
    }
    await client.query(
      "DELETE FROM booking.public_rate_buckets WHERE tenant_id=$1 AND window_start<now()-interval '2 days'",
      [tenantId],
    );
    await client.query(
      'DELETE FROM booking.customer_portal_access WHERE tenant_id=$1 AND expires_at<=now()',
      [tenantId],
    );
    return true;
  });
  if (!allowed) throw new AppError('RATE_LIMITED');
}
const ipKey = (ip: string | null) => 'ip:' + (ip?.split(',')[0]?.trim().slice(0, 100) || 'unknown');
async function lookupCustomer(client: PoolClient, tenant: TenantId, email: string) {
  const result = await client.query<{ id: string }>(
    `SELECT id FROM crm.customers WHERE tenant_id=$1 AND status='active' AND deleted_at IS NULL
      AND lower(trim(email))=$2 LIMIT 2`,
    [tenant, email],
  );
  return result.rows.length === 1 ? result.rows[0]!.id : null;
}
async function currentCustomer(
  client: PoolClient,
  tenant: TenantId,
  access: Access,
): Promise<string | null> {
  if (!access.customer_id) return null;
  const result = await client.query<{ email: string }>(
    `SELECT lower(trim(email)) AS email FROM crm.customers WHERE tenant_id=$1 AND id=$2
      AND status='active' AND deleted_at IS NULL AND email IS NOT NULL FOR SHARE`,
    [tenant, access.customer_id],
  );
  const email = result.rows[0]?.email;
  if (!email || emailHash(tenant, email) !== access.email_hash) return null;
  return (await lookupCustomer(client, tenant, email)) === access.customer_id
    ? access.customer_id
    : null;
}
export async function requestCustomerAccess(
  pool: Pool,
  slug: string,
  email: string,
  ip: string | null,
  sender: Pick<ResendMessagingAdapter, 'sendEmail'>,
) {
  const tenant = await resolveCustomerPortal(pool, slug);
  const normalized = email.trim().toLowerCase();
  const hash = emailHash(tenant, normalized);
  await budget(pool, tenant, 'request', [
    { key: 'all', limit: 300 },
    { key: ipKey(ip), limit: 20 },
    { key: hash, limit: 3 },
  ]);
  const token = randomToken();
  await withTenantTransaction(pool, ctx(tenant), async (client) => {
    await lockIdentity(client, tenant, hash);
    const customer = await lookupCustomer(client, tenant, normalized);
    await client.query(
      `INSERT INTO booking.customer_portal_access(tenant_id,token_hash,kind,customer_id,email_hash,expires_at)
      VALUES($1,$2,'challenge',$3,$4,now()+interval '15 minutes')`,
      [tenant, tokenHash(token), customer, hash],
    );
  });
  // Send the same message for known and unknown addresses; no CRM enumeration.
  const url = new URL(
    '/book/' + encodeURIComponent(slug) + '/client',
    getServerEnv().NEXT_PUBLIC_APP_URL,
  );
  const result = await sender.sendEmail({
    to: normalized,
    subject: 'Acceso a tus citas · BARBETHEUS',
    textBody:
      'Usa este código para crear o recuperar tu cuenta. Caduca en 15 minutos y funciona una sola vez. Si no lo solicitaste, ignora este mensaje.\n' +
      url.toString() +
      '\nCódigo:\n' +
      token,
    idempotencyKey: 'customer-portal-' + tokenHash(token),
  });
  if (result.outcome !== 'sent' || !result.providerMessageId)
    throw new AppError('SERVICE_UNAVAILABLE');
}
async function createCustomerSession(client: PoolClient, tenant: TenantId, access: Access) {
  const session = randomToken();
  const customer = await currentCustomer(client, tenant, access);
  await client.query(
    `INSERT INTO booking.customer_portal_access(tenant_id,token_hash,kind,customer_id,email_hash,expires_at)
      VALUES($1,$2,'session',$3,$4,now()+interval '8 hours')`,
    [tenant, tokenHash(session), customer, access.email_hash],
  );
  return session;
}
async function lockIdentity(client: PoolClient, tenant: TenantId, emailHash: string) {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('customer-portal:' || $1::text || ':' || $2,0))",
    [tenant, emailHash],
  );
}
export async function verifyCustomerAccess(
  pool: Pool,
  slug: string,
  token: string,
  password: string,
  ip: string | null,
) {
  if (!validToken(token)) throw new AppError('UNAUTHORIZED');
  const tenant = await resolveCustomerPortal(pool, slug);
  await budget(pool, tenant, 'verify', [
    { key: 'all', limit: 1500 },
    { key: ipKey(ip), limit: 60 },
  ]);
  return withTenantTransaction(pool, ctx(tenant), async (client) => {
    const peek = (
      await client.query<Access>(
        "SELECT customer_id,email_hash FROM booking.customer_portal_access WHERE tenant_id=$1 AND token_hash=$2 AND kind='challenge' AND consumed_at IS NULL AND expires_at>now()",
        [tenant, tokenHash(token)],
      )
    ).rows[0];
    if (!peek) throw new AppError('UNAUTHORIZED');
    await lockIdentity(client, tenant, peek.email_hash);
    // CRM row lock precedes credential updates (same order as the identity-change trigger).
    const customer = await currentCustomer(client, tenant, peek);
    const result = await client.query<Access>(
      `UPDATE booking.customer_portal_access SET consumed_at=now() WHERE tenant_id=$1 AND token_hash=$2
      AND kind='challenge' AND consumed_at IS NULL AND expires_at>now() RETURNING customer_id,email_hash`,
      [tenant, tokenHash(token)],
    );
    const access = result.rows[0];
    if (!access) throw new AppError('UNAUTHORIZED');
    await client.query(
      `INSERT INTO booking.customer_portal_accounts(tenant_id,email_hash,customer_id,password_hash)
      VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id,email_hash) DO UPDATE SET
      customer_id=EXCLUDED.customer_id,password_hash=EXCLUDED.password_hash,verified_at=now()`,
      [tenant, access.email_hash, customer, hashStaffPassword(password)],
    );
    // Password recovery revokes all older sessions, check-in codes and outstanding verification codes.
    await client.query(
      'DELETE FROM booking.customer_portal_access WHERE tenant_id=$1 AND email_hash=$2',
      [tenant, access.email_hash],
    );
    return createCustomerSession(client, tenant, { ...access, customer_id: customer });
  });
}
export async function loginCustomer(
  pool: Pool,
  slug: string,
  email: string,
  password: string,
  ip: string | null,
) {
  const tenant = await resolveCustomerPortal(pool, slug);
  const hash = emailHash(tenant, email.trim().toLowerCase());
  await budget(pool, tenant, 'login', [
    { key: 'all', limit: 1500 },
    { key: ipKey(ip), limit: 60 },
    { key: hash, limit: 10 },
  ]);
  return withTenantTransaction(pool, ctx(tenant), async (client) => {
    await lockIdentity(client, tenant, hash);
    const account = (
      await client.query<Access & { password_hash: string }>(
        'SELECT customer_id,email_hash,password_hash FROM booking.customer_portal_accounts WHERE tenant_id=$1 AND email_hash=$2',
        [tenant, hash],
      )
    ).rows[0];
    // Run the same scrypt work for unknown addresses, to reduce account enumeration.
    const dummy = 'scrypt$' + '0'.repeat(32) + '$' + '0'.repeat(128);
    if (!verifyStaffPassword(password, account?.password_hash ?? dummy) || !account)
      throw new AppError('UNAUTHORIZED');
    return createCustomerSession(client, tenant, account);
  });
}
async function sessionAccess(client: PoolClient, tenant: TenantId, token: string) {
  if (!validToken(token)) throw new AppError('UNAUTHORIZED');
  const query = `SELECT customer_id,email_hash FROM booking.customer_portal_access WHERE tenant_id=$1 AND token_hash=$2
    AND kind='session' AND expires_at>now() AND consumed_at IS NULL`;
  const args = [tenant, tokenHash(token)];
  const access = (await client.query<Access>(query, args)).rows[0];
  if (!access) throw new AppError('UNAUTHORIZED');
  const customer = await currentCustomer(client, tenant, access);
  // Recheck after waiting on the CRM row; password resets and identity changes may have revoked it.
  if (!(await client.query(query + ' FOR UPDATE', args)).rows[0])
    throw new AppError('UNAUTHORIZED');
  return { ...access, customer_id: customer };
}
export async function logoutCustomer(pool: Pool, slug: string, token: string) {
  if (!validToken(token)) return;
  const tenant = await resolveCustomerPortal(pool, slug);
  await withTenantTransaction(pool, ctx(tenant), async (client) => {
    await client.query(
      "DELETE FROM booking.customer_portal_access WHERE tenant_id=$1 AND token_hash=$2 AND kind='session'",
      [tenant, tokenHash(token)],
    );
  });
}
// No financial mutation: only new explicitly pay-at-shop public reservations with frozen cancellation terms.
const cancelCondition = `a.status='confirmed' AND a.source='public' AND a.policy_snapshot->>'publicPayAtShop'='true'
 AND a.start_at > now() AND a.start_at >= now()+make_interval(hours => (a.policy_snapshot->>'freeCancelHours')::integer)
 AND NOT EXISTS(SELECT 1 FROM booking.appointment_deposits d WHERE d.tenant_id=a.tenant_id AND d.appointment_ref=a.id::text)`;
const checkinCondition = `a.status='confirmed' AND a.start_at<=now()+interval '30 minutes' AND a.end_at>now()
 AND b.status='active' AND b.deleted_at IS NULL`;
export async function customerHistory(
  pool: Pool,
  slug: string,
  session: string,
): Promise<CustomerAppointment[]> {
  const tenant = await resolveCustomerPortal(pool, slug);
  return withTenantTransaction(pool, ctx(tenant), async (client) => {
    const access = await sessionAccess(client, tenant, session);
    if (!access.customer_id) return [];
    const result = await client.query<
      Omit<CustomerAppointment, 'startAt' | 'endAt'> & { startAt: Date; endAt: Date }
    >(
      `SELECT a.id,upper(right(a.id::text,8)) AS folio,b.name AS branch,b.time_zone AS "timeZone",a.status,
      a.start_at AS "startAt",a.end_at AS "endAt",
      COALESCE((SELECT array_agg(i.service_name ORDER BY i.created_at,i.id) FROM booking.appointment_items i
      WHERE i.tenant_id=a.tenant_id AND i.appointment_id=a.id),ARRAY[]::text[]) AS services,
      COALESCE((${cancelCondition}),false) AS "canCancel",
      (${checkinCondition}) AS "canCheckIn",
      (a.status='completed' AND a.end_at<=now() AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='booking' AND table_name='post_visit_reviews' AND column_name='verified_customer') AND NOT EXISTS(SELECT 1 FROM booking.post_visit_reviews r WHERE r.tenant_id=a.tenant_id AND r.appointment_id=a.id AND to_jsonb(r)->>'verified_customer'='true')) AS "canReview"
      FROM booking.appointments a JOIN core.branches b ON b.tenant_id=a.tenant_id AND b.id=a.branch_id
      WHERE a.tenant_id=$1 AND a.customer_id=$2 AND a.status NOT IN ('hold','expired')
      ORDER BY a.start_at DESC,a.id LIMIT 100`,
      [tenant, access.customer_id],
    );
    return result.rows.map((row) => ({
      ...row,
      startAt: row.startAt.toISOString(),
      endAt: row.endAt.toISOString(),
    }));
  });
}
/** One private, verified-customer survey per completed visit. Never publish or send externally. */
export async function submitVerifiedVisitReview(
  pool: Pool,
  slug: string,
  session: string,
  input: { appointmentId: string; rating: number; comment: string },
  requestId: RequestId,
) {
  const tenant = await resolveCustomerPortal(pool, slug);
  if (
    !Number.isInteger(input.rating) ||
    input.rating < 1 ||
    input.rating > 5 ||
    input.comment.length > 1000
  )
    throw new AppError('VALIDATION_ERROR');
  return withTenantTransaction(pool, ctx(tenant), async (client) => {
    const access = await sessionAccess(client, tenant, session);
    const readiness = await client.query<{ ready: boolean }>(
      "SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='booking' AND table_name='post_visit_reviews' AND column_name='verified_customer') AS ready",
    );
    if (!readiness.rows[0]?.ready) throw new AppError('SERVICE_UNAVAILABLE');
    const {
      rows: [appointment],
    } = await client.query<{ branch_id: string }>(
      `SELECT branch_id FROM booking.appointments WHERE tenant_id=$1 AND id=$2 AND customer_id=$3 AND status='completed' AND end_at<=now() FOR UPDATE`,
      [tenant, input.appointmentId, access.customer_id],
    );
    if (!appointment) throw new AppError('RULE_VIOLATION');
    const result = await client.query<{ id: string }>(
      `INSERT INTO booking.post_visit_reviews(tenant_id,branch_id,appointment_id,rating,comment,published,verified_customer) VALUES($1,$2,$3,$4,$5,false,true) ON CONFLICT(tenant_id,appointment_id,verified_customer) DO NOTHING RETURNING id`,
      [tenant, appointment.branch_id, input.appointmentId, input.rating, input.comment],
    );
    if (!result.rows[0]) return { saved: true };
    await recordAuditEvent(client, {
      tenantId: tenant,
      actorUserId: guestUserId,
      action: 'booking.review.verified_customer',
      targetType: 'post_visit_review',
      targetId: result.rows[0].id,
      outcome: 'success',
      requestId,
      metadata: { appointmentId: input.appointmentId, rating: input.rating },
    });
    return { saved: true };
  });
}
async function transition(
  client: PoolClient,
  tenant: TenantId,
  id: string,
  status: 'cancelled' | 'checked_in',
  requestId: RequestId,
) {
  await client.query(
    `UPDATE booking.appointments SET status=$3,version=version+1,
    cancellation_reason=CASE WHEN $3='cancelled' THEN 'Cliente · portal verificado' ELSE cancellation_reason END
    WHERE tenant_id=$1 AND id=$2`,
    [tenant, id, status],
  );
  await client.query(
    "UPDATE booking.resource_allocations SET status=$3 WHERE tenant_id=$1 AND appointment_id=$2 AND status='confirmed'",
    [tenant, id, status],
  );
  await client.query(
    'INSERT INTO audit.outbox_events(tenant_id,event_type,payload,request_id) VALUES($1,$2,$3::jsonb,$4)',
    [tenant, 'appointment.' + status, JSON.stringify({ appointmentId: id, status }), requestId],
  );
  await replaceBookingWhatsApp(
    client,
    tenant,
    id,
    requestId,
    status === 'cancelled' ? 'cancelled' : null,
  );
  await recordAuditEvent(client, {
    tenantId: tenant,
    actorUserId: guestUserId,
    action: 'booking.appointment.' + status,
    targetType: 'appointment',
    targetId: id,
    outcome: 'success',
    requestId,
    clientIp: null,
    metadata: { source: 'verified_customer' },
  });
}
export async function cancelCustomerAppointment(
  pool: Pool,
  slug: string,
  session: string,
  id: string,
  requestId: RequestId,
) {
  const tenant = await resolveCustomerPortal(pool, slug);
  await withTenantTransaction(pool, ctx(tenant), async (client) => {
    const access = await sessionAccess(client, tenant, session);
    const result = await client.query(
      `SELECT a.id FROM booking.appointments a WHERE a.tenant_id=$1 AND a.id=$2 AND a.customer_id=$3 AND (${cancelCondition}) FOR UPDATE OF a`,
      [tenant, id, access.customer_id],
    );
    if (result.rowCount !== 1) throw new AppError('RULE_VIOLATION');
    await transition(client, tenant, id, 'cancelled', requestId);
  });
}
export async function issueCustomerCheckin(pool: Pool, slug: string, session: string, id: string) {
  const tenant = await resolveCustomerPortal(pool, slug);
  const token = randomToken();
  await withTenantTransaction(pool, ctx(tenant), async (client) => {
    const access = await sessionAccess(client, tenant, session);
    const result = await client.query(
      `SELECT a.id FROM booking.appointments a JOIN core.branches b ON b.tenant_id=a.tenant_id AND b.id=a.branch_id
    WHERE a.tenant_id=$1 AND a.id=$2 AND a.customer_id=$3 AND (${checkinCondition}) FOR UPDATE OF a`,
      [tenant, id, access.customer_id],
    );
    if (result.rowCount !== 1) throw new AppError('RULE_VIOLATION');
    await client.query(
      "DELETE FROM booking.customer_portal_access WHERE tenant_id=$1 AND appointment_id=$2 AND kind='checkin'",
      [tenant, id],
    );
    await client.query(
      `INSERT INTO booking.customer_portal_access(tenant_id,token_hash,kind,customer_id,email_hash,appointment_id,expires_at)
      VALUES($1,$2,'checkin',$3,$4,$5,now()+interval '5 minutes')`,
      [tenant, tokenHash(token), access.customer_id, access.email_hash, id],
    );
  });
  return token;
}
export async function redeemCustomerCheckin(
  pool: Pool,
  slug: string,
  branchId: string,
  token: string,
  ip: string | null,
  requestId: RequestId,
) {
  if (!validToken(token)) throw new AppError('UNAUTHORIZED');
  const tenant = await resolveCustomerPortal(pool, slug);
  await budget(pool, tenant, 'checkin', [
    { key: 'all', limit: 1500 },
    { key: ipKey(ip), limit: 80 },
  ]);
  return withTenantTransaction(pool, ctx(tenant), async (client) => {
    // Lock appointment before consuming credential; same order as issuance.
    const access = (
      await client.query<Access & { appointment_id: string }>(
        `SELECT customer_id,email_hash,appointment_id FROM booking.customer_portal_access
      WHERE tenant_id=$1 AND token_hash=$2 AND kind='checkin' AND expires_at>now() AND consumed_at IS NULL`,
        [tenant, tokenHash(token)],
      )
    ).rows[0];
    if (!access) throw new AppError('UNAUTHORIZED');
    const customer = await currentCustomer(client, tenant, access);
    const result = await client.query<{ id: string; folio: string }>(
      `SELECT a.id,upper(right(a.id::text,8)) AS folio FROM booking.appointments a
      JOIN core.branches b ON b.tenant_id=a.tenant_id AND b.id=a.branch_id
      WHERE a.tenant_id=$1 AND a.id=$2 AND a.customer_id=$3 AND a.branch_id=$4 AND (${checkinCondition}) FOR UPDATE OF a`,
      [tenant, access.appointment_id, customer, branchId],
    );
    if (!result.rows[0]) throw new AppError('RULE_VIOLATION');
    const consumed = await client.query(
      `UPDATE booking.customer_portal_access SET consumed_at=now()
      WHERE tenant_id=$1 AND token_hash=$2 AND kind='checkin' AND expires_at>now() AND consumed_at IS NULL RETURNING token_hash`,
      [tenant, tokenHash(token)],
    );
    if (consumed.rowCount !== 1) throw new AppError('UNAUTHORIZED');
    await transition(client, tenant, result.rows[0].id, 'checked_in', requestId);
    return { folio: result.rows[0].folio };
  });
}
