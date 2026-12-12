import { createHmac } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { getServerEnv } from '@/shared/config/env';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import { findContactMatches, lockCustomerIdentity } from './customer-identity';
import {
  normalizeEmail,
  normalizePhone,
  type createMvpCustomerSchema,
  type updateMvpCustomerSchema,
  type mvpCustomerNoteSchema,
  type mvpCustomerSearchSchema,
} from '../domain/mvp-customer';

type Actor = VerifiedActorContext;
type Contact = z.infer<typeof createMvpCustomerSchema>;
type Meta = { requestId: RequestId; idempotencyKey: string };
type CustomerRow = {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  preferredResourceId: string | null;
  preferredBarber: string | null;
  version: number;
};
const customerFields = `c.id,c.full_name AS "fullName",c.email,c.phone,
  c.preferred_resource_id AS "preferredResourceId",r.name AS "preferredBarber",c.mvp_version AS version`;
const customerJoin =
  'LEFT JOIN core.resources r ON r.tenant_id=c.tenant_id AND r.id=c.preferred_resource_id';
const active = "c.status='active' AND c.deleted_at IS NULL";
const scope = (actor: Actor) => ({ tenantId: actor.tenantId, userId: actor.userId });

function authorize(actor: Actor, write = false) {
  if (
    resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp' ||
    !['owner', 'receptionist'].includes(actor.role) ||
    actor.apiKeyId ||
    actor.customRoleCode
  ) {
    throw new AppError('FORBIDDEN');
  }
  assertAuthorized(actor, {
    action: write ? 'customer.write' : 'customer.read',
    tenantId: actor.tenantId,
  });
}

async function getCustomer(client: PoolClient, actor: Actor, id: string): Promise<CustomerRow> {
  const res = await client.query<CustomerRow>(
    `SELECT ${customerFields} FROM crm.customers c ${customerJoin}
     WHERE c.tenant_id=$1 AND c.id=$2 AND ${active}`,
    [actor.tenantId, id],
  );
  if (!res.rows[0]) throw new AppError('NOT_FOUND');
  return res.rows[0];
}

export async function searchMvpCustomers(
  pool: Pool,
  actor: Actor,
  input: z.infer<typeof mvpCustomerSearchSchema>,
) {
  authorize(actor);
  return withTenantTransaction(pool, scope(actor), async (client) => {
    const q = input.query.replace(/[\\%_]/g, (char) => '\\' + char);
    const result = await client.query<CustomerRow>(
      `SELECT ${customerFields} FROM crm.customers c ${customerJoin}
       WHERE c.tenant_id=$1 AND ${active} AND ($3::uuid IS NULL OR c.id>$3)
        AND ($2='' OR c.full_name ILIKE '%'||$2||'%' OR c.email ILIKE '%'||$2||'%'
          OR c.phone ILIKE '%'||$2||'%' OR ($4::text IS NOT NULL AND regexp_replace(coalesce(c.phone,''),'[^0-9]','','g') LIKE '%'||$4||'%'))
       ORDER BY c.id LIMIT 51`,
      [
        actor.tenantId,
        q,
        input.after ?? null,
        /^[+0-9 ()-]+$/.test(input.query) && (normalizePhone(input.query)?.length ?? 0) >= 3
          ? normalizePhone(input.query)
          : null,
      ],
    );
    const items = result.rows.slice(0, 50);
    return { items, nextCursor: result.rows.length > 50 ? (items.at(-1)?.id ?? null) : null };
  });
}

export async function listMvpPreferredBarbers(pool: Pool, actor: Actor) {
  authorize(actor);
  return withTenantTransaction(
    pool,
    scope(actor),
    async (client) =>
      (
        await client.query<{ id: string; name: string }>(
          `SELECT r.id,r.name FROM core.resources r JOIN iam.staff_credentials sc
     ON sc.tenant_id=r.tenant_id AND sc.resource_id=r.id AND sc.branch_id=r.branch_id
     WHERE r.tenant_id=$1 AND r.active AND r.deleted_at IS NULL
       AND sc.active AND sc.role_code='barber' ORDER BY r.name,r.id`,
          [actor.tenantId],
        )
      ).rows,
  );
}

export async function readMvpCustomer(pool: Pool, actor: Actor, id: string, before?: string) {
  authorize(actor);
  return withTenantTransaction(pool, scope(actor), async (client) => {
    const customer = await getCustomer(client, actor, id);
    // Keyset cursor must belong to this customer's own history.
    const cursor = before
      ? (
          await client.query<{ start_at: Date }>(
            'SELECT start_at FROM booking.appointments WHERE tenant_id=$1 AND customer_id=$2 AND id=$3',
            [actor.tenantId, id, before],
          )
        ).rows[0]
      : undefined;
    if (before && !cursor) throw new AppError('NOT_FOUND');
    const appointments = await client.query(
      `SELECT a.id,a.start_at AS "startAt",a.end_at AS "endAt",a.status,
       (SELECT string_agg(i.service_name, ', ' ORDER BY i.id) FROM booking.appointment_items i WHERE i.tenant_id=a.tenant_id AND i.appointment_id=a.id) AS services,
       (SELECT string_agg(DISTINCT r.name, ', ' ORDER BY r.name) FROM booking.appointment_items i JOIN core.resources r ON r.tenant_id=i.tenant_id AND r.id=i.resource_id WHERE i.tenant_id=a.tenant_id AND i.appointment_id=a.id) AS barbers
       FROM booking.appointments a WHERE a.tenant_id=$1 AND a.customer_id=$2
       AND ($3::timestamptz IS NULL OR (a.start_at,a.id)<($3,$4::uuid))
       ORDER BY a.start_at DESC,a.id DESC LIMIT 51`,
      [actor.tenantId, id, cursor?.start_at ?? null, before ?? null],
    );
    const notes = await client.query(
      `SELECT id,body,purpose,visibility,created_at AS "createdAt" FROM crm.notes
       WHERE tenant_id=$1 AND customer_id=$2 AND (visibility='staff' OR $3::boolean)
       ORDER BY created_at DESC,id DESC LIMIT 100`,
      [actor.tenantId, id, actor.role === 'owner'],
    );
    const branch = await client.query<{ time_zone: string }>(
      "SELECT time_zone FROM core.branches WHERE tenant_id=$1 AND status='active' AND deleted_at IS NULL",
      [actor.tenantId],
    );
    return {
      ...customer,
      appointments: appointments.rows.slice(0, 50),
      nextHistoryCursor: appointments.rows.length > 50 ? (appointments.rows[49]?.id ?? null) : null,
      notes: notes.rows,
      timeZone: branch.rows[0]?.time_zone ?? 'UTC',
    };
  });
}

async function validateContact(
  client: PoolClient,
  actor: Actor,
  contact: Contact,
  excludeId: string | null,
  existing?: CustomerRow,
) {
  const email = normalizeEmail(contact.email);
  const phone = normalizePhone(contact.phone);
  if (
    (!existing ||
      normalizeEmail(existing.email) !== email ||
      normalizePhone(existing.phone) !== phone) &&
    (await findContactMatches(client, actor.tenantId, { email, phone }, excludeId)).length
  ) {
    throw new AppError('CONFLICT', {
      details: [{ issue: 'Contact is already in use; search for the existing profile.' }],
    });
  }
  if (
    contact.preferredResourceId &&
    contact.preferredResourceId !== existing?.preferredResourceId
  ) {
    const preferred = await client.query(
      `SELECT r.id FROM core.resources r JOIN iam.staff_credentials sc
      ON sc.tenant_id=r.tenant_id AND sc.resource_id=r.id AND sc.branch_id=r.branch_id
      WHERE r.tenant_id=$1 AND r.id=$2 AND r.active AND r.deleted_at IS NULL AND sc.active AND sc.role_code='barber'`,
      [actor.tenantId, contact.preferredResourceId],
    );
    if (!preferred.rowCount) throw new AppError('NOT_FOUND');
  }
  return { email, phone };
}

async function idempotent(
  client: PoolClient,
  actor: Actor,
  endpoint: string,
  input: unknown,
  meta: Meta,
  execute: () => Promise<string>,
) {
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(meta.idempotencyKey)) throw new AppError('VALIDATION_ERROR');
  const digest = createHmac('sha256', getServerEnv().TENANT_HASH_SALT)
    .update(JSON.stringify(input))
    .digest('hex');
  const previous = await client.query<{ payload_hash: string; response_body: { id: string } }>(
    'SELECT payload_hash,response_body FROM audit.idempotency_keys WHERE tenant_id=$1 AND actor_user_id=$2 AND endpoint=$3 AND idempotency_key=$4',
    [actor.tenantId, actor.userId, endpoint, meta.idempotencyKey],
  );
  if (previous.rows[0]) {
    if (previous.rows[0].payload_hash !== digest) throw new AppError('IDEMPOTENCY_MISMATCH');
    return previous.rows[0].response_body.id;
  }
  const id = await execute();
  await client.query(
    `INSERT INTO audit.idempotency_keys(tenant_id,actor_user_id,endpoint,idempotency_key,payload_hash,response_status,response_body,expires_at)
    VALUES($1,$2,$3,$4,$5,200,$6::jsonb,now()+interval '24 hours')`,
    [actor.tenantId, actor.userId, endpoint, meta.idempotencyKey, digest, JSON.stringify({ id })],
  );
  return id;
}

export async function createMvpCustomer(pool: Pool, actor: Actor, input: Contact, meta: Meta) {
  authorize(actor, true);
  return withTenantTransaction(pool, scope(actor), async (client) => {
    await lockCustomerIdentity(client, actor.tenantId);
    const id = await idempotent(client, actor, 'mvp.customer.create', input, meta, async () => {
      const contact = await validateContact(client, actor, input, null);
      const inserted = await client.query<{ id: string }>(
        'INSERT INTO crm.customers(tenant_id,full_name,email,phone,preferred_resource_id) VALUES($1,$2,$3,$4,$5) RETURNING id',
        [actor.tenantId, input.fullName, contact.email, contact.phone, input.preferredResourceId],
      );
      const newId = inserted.rows[0]?.id;
      if (!newId) throw new AppError('INTERNAL_ERROR');
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'crm.customer.created',
        targetType: 'customer',
        targetId: newId,
        outcome: 'success',
        requestId: meta.requestId,
      });
      return newId;
    });
    return getCustomer(client, actor, id);
  });
}

export async function updateMvpCustomer(
  pool: Pool,
  actor: Actor,
  id: string,
  input: z.infer<typeof updateMvpCustomerSchema>,
  meta: Meta,
) {
  authorize(actor, true);
  return withTenantTransaction(pool, scope(actor), async (client) => {
    await lockCustomerIdentity(client, actor.tenantId);
    await idempotent(client, actor, 'mvp.customer.update:' + id, input, meta, async () => {
      const existing = await getCustomer(client, actor, id);
      if (existing.version !== input.expectedVersion) throw new AppError('CONFLICT');
      const contact = await validateContact(client, actor, input, id, existing);
      const updated = await client.query(
        `UPDATE crm.customers SET full_name=$3,email=$4,phone=$5,preferred_resource_id=$6,mvp_version=mvp_version+1
        WHERE tenant_id=$1 AND id=$2 AND mvp_version=$7 AND status='active' AND deleted_at IS NULL RETURNING id`,
        [
          actor.tenantId,
          id,
          input.fullName,
          contact.email,
          contact.phone,
          input.preferredResourceId,
          input.expectedVersion,
        ],
      );
      if (updated.rowCount !== 1) throw new AppError('CONFLICT');
      // A reservation consent is tied to its original address. Do not redirect queued mail.
      if (normalizeEmail(existing.email) !== contact.email) {
        await client.query(
          'UPDATE booking.appointments SET notify_email=false WHERE tenant_id=$1 AND customer_id=$2 AND notify_email',
          [actor.tenantId, id],
        );
        await client.query(
          "UPDATE messaging.messages SET status='invalidated' WHERE tenant_id=$1 AND customer_id=$2 AND status='queued' AND (dedup_key LIKE 'mvp-booking:%' OR dedup_key LIKE 'mvp-receipt:%')",
          [actor.tenantId, id],
        );
      }
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'crm.customer.updated',
        targetType: 'customer',
        targetId: id,
        outcome: 'success',
        requestId: meta.requestId,
        metadata: {
          contactChanged:
            normalizeEmail(existing.email) !== contact.email ||
            normalizePhone(existing.phone) !== contact.phone,
        },
      });
      return id;
    });
    return getCustomer(client, actor, id);
  });
}

export async function addMvpCustomerNote(
  pool: Pool,
  actor: Actor,
  id: string,
  input: z.infer<typeof mvpCustomerNoteSchema>,
  meta: Meta,
) {
  authorize(actor, true);
  if (input.visibility === 'manager_only' && actor.role !== 'owner')
    throw new AppError('FORBIDDEN');
  return withTenantTransaction(pool, scope(actor), async (client) => {
    await lockCustomerIdentity(client, actor.tenantId);
    await getCustomer(client, actor, id);
    const noteId = await idempotent(
      client,
      actor,
      'mvp.customer.note:' + id,
      input,
      meta,
      async () => {
        const row = await client.query<{ id: string }>(
          `INSERT INTO crm.notes(tenant_id,customer_id,purpose,visibility,body,created_by_user_id)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
          [actor.tenantId, id, input.purpose, input.visibility, input.body, actor.userId],
        );
        const createdId = row.rows[0]?.id;
        if (!createdId) throw new AppError('INTERNAL_ERROR');
        await recordAuditEvent(client, {
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          action: 'crm.note.created',
          targetType: 'customer',
          targetId: id,
          outcome: 'success',
          requestId: meta.requestId,
          metadata: { purpose: input.purpose, visibility: input.visibility },
        });
        return createdId;
      },
    );
    return { id: noteId };
  });
}
