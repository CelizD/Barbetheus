import { createHmac } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { getServerEnv } from '@/shared/config/env';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import {
  assertAuthorized,
  assertInteractiveSession,
  type VerifiedActorContext,
} from '@/modules/iam';
import { recordAuditEvent } from '@/modules/audit';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';

type Kind = 'confirmed' | 'rescheduled' | 'cancelled' | 'reminder';
export const WA_BOOKING_PREFIX = 'booking-wa:';
export const WA_BOOKING_CODES: Record<Kind, string> = {
  confirmed: 'bt_booking_confirmed',
  rescheduled: 'bt_booking_rescheduled',
  cancelled: 'bt_booking_cancelled',
  reminder: 'bt_booking_reminder',
};
export function bookingWhatsAppConfigured() {
  const e = getServerEnv();
  return (
    resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'legacy' &&
    e.FF_WHATSAPP_BOOKING_AUTOMATION &&
    Boolean(e.WHATSAPP_ACCESS_TOKEN && e.WHATSAPP_PHONE_NUMBER_ID)
  );
}
/** Never infer a country code from a local phone number. Initial MX/US market only. */
export function bookingWhatsAppPhone(value: string | null) {
  if (!value) return null;
  const normalized = value
    .trim()
    .replace(/[ ()-]/g, '')
    .replace(/^\+/, '');
  return /^(?:52[0-9]{10}|1[0-9]{10})$/.test(normalized) ? normalized : null;
}
export function bookingWhatsAppRecipientHash(tenantId: string, phone: string) {
  return createHmac('sha256', getServerEnv().TENANT_HASH_SALT)
    .update('booking-wa:' + tenantId + ':' + phone)
    .digest('hex');
}
function authorize(actor: VerifiedActorContext) {
  assertInteractiveSession(actor);
  if (actor.role !== 'owner' || actor.customRoleCode) throw new AppError('FORBIDDEN');
  assertAuthorized(actor, { action: 'messaging.manage', tenantId: actor.tenantId });
}
export async function getBookingWhatsAppSettings(pool: Pool, actor: VerifiedActorContext) {
  authorize(actor);
  // When the platform flag is off there is no runtime dependency on the new migration.
  const configured = bookingWhatsAppConfigured();
  if (!configured) return { configured: false, enabled: false };
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => ({
      configured,
      enabled:
        (
          await c.query<{ enabled: boolean }>(
            'SELECT enabled FROM messaging.booking_whatsapp_settings WHERE tenant_id=$1',
            [actor.tenantId],
          )
        ).rows[0]?.enabled === true,
    }),
  );
}
export async function setBookingWhatsAppSettings(
  pool: Pool,
  actor: VerifiedActorContext,
  enabled: boolean,
  requestId: RequestId,
) {
  authorize(actor);
  if (enabled && !bookingWhatsAppConfigured()) throw new AppError('SERVICE_UNAVAILABLE');
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      await client.query(
        `INSERT INTO messaging.booking_whatsapp_settings(tenant_id,enabled) VALUES($1,$2)
      ON CONFLICT(tenant_id) DO UPDATE SET enabled=EXCLUDED.enabled,updated_at=now()`,
        [actor.tenantId, enabled],
      );
      if (!enabled)
        await client.query(
          "UPDATE messaging.messages SET status='invalidated',suppression_reason='owner_disabled' WHERE tenant_id=$1 AND status='queued' AND dedup_key LIKE 'booking-wa:%'",
          [actor.tenantId],
        );
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'messaging.booking_whatsapp.settings',
        targetType: 'tenant',
        targetId: actor.tenantId,
        outcome: 'success',
        requestId,
        clientIp: null,
        metadata: { enabled },
      });
      return { configured: bookingWhatsAppConfigured(), enabled };
    },
  );
}
/** DB-authoritative scheduling in the appointment transaction; no provider call here. */
export async function replaceBookingWhatsApp(
  client: PoolClient,
  tenantId: string,
  appointmentId: string,
  requestId: RequestId,
  kind: Exclude<Kind, 'reminder'> | null,
) {
  if (!bookingWhatsAppConfigured()) return;
  await client.query(
    `UPDATE messaging.messages m SET status='invalidated' WHERE m.tenant_id=$1 AND m.appointment_id=$2 AND m.status='queued' AND m.dedup_key LIKE 'booking-wa:%'
    AND ($3::boolean OR NOT EXISTS(SELECT 1 FROM booking.appointments a WHERE a.tenant_id=m.tenant_id AND a.id=m.appointment_id AND m.dedup_key LIKE ('booking-wa:'||a.id||':'||a.version||':%')))`,
    [tenantId, appointmentId, kind === null],
  );
  if (!kind) return;
  const row = (
    await client.query<{
      customer_id: string;
      phone: string;
      branch_name: string;
      time_zone: string;
      start_at: Date;
      version: number;
    }>(
      `SELECT a.customer_id,c.phone,b.name AS branch_name,b.time_zone,a.start_at,a.version
     FROM booking.appointments a
     JOIN crm.customers c ON c.tenant_id=a.tenant_id AND c.id=a.customer_id
     JOIN core.branches b ON b.tenant_id=a.tenant_id AND b.id=a.branch_id
     JOIN messaging.booking_whatsapp_settings s ON s.tenant_id=a.tenant_id AND s.enabled
     JOIN crm.consents co ON co.tenant_id=a.tenant_id AND co.customer_id=a.customer_id
      AND co.channel='whatsapp' AND co.purpose='transactional' AND co.granted
     WHERE a.tenant_id=$1 AND a.id=$2 AND c.status='active' AND c.deleted_at IS NULL
      AND c.phone IS NOT NULL AND b.status='active' AND b.deleted_at IS NULL
      AND a.status=$3`,
      [tenantId, appointmentId, kind === 'cancelled' ? 'cancelled' : 'confirmed'],
    )
  ).rows[0];
  const phone = bookingWhatsAppPhone(row?.phone ?? null);
  if (!row || !phone) return;
  const when = new Intl.DateTimeFormat('es-MX', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: row.time_zone,
  }).format(row.start_at);
  const labels: Record<Kind, string> = {
    confirmed: 'Cita confirmada',
    rescheduled: 'Cita reprogramada',
    cancelled: 'Cita cancelada',
    reminder: 'Recordatorio de tu cita',
  };
  const events: { kind: Kind; due: Date }[] = [{ kind, due: new Date() }];
  if (kind !== 'cancelled' && row.start_at.getTime() - Date.now() > 86_400_000)
    events.push({ kind: 'reminder', due: new Date(row.start_at.getTime() - 86_400_000) });
  for (const event of events) {
    const code = WA_BOOKING_CODES[event.kind];
    const dedup = WA_BOOKING_PREFIX + appointmentId + ':' + row.version + ':' + event.kind;
    if (
      (
        await client.query(
          'SELECT id FROM messaging.messages WHERE tenant_id=$1 AND dedup_key=$2',
          [tenantId, dedup],
        )
      ).rowCount
    )
      continue;
    const body = (
      labels[event.kind] +
      '. ' +
      row.branch_name +
      ' — ' +
      when +
      ' (' +
      row.time_zone +
      ').'
    ).replace(/\s+/g, ' ');
    await client.query(
      `INSERT INTO messaging.templates(tenant_id,code,channel,purpose,locale,version_number,subject,body_template)
      VALUES($1,$2,'whatsapp','transactional','es',1,$3,'{{body}}')
      ON CONFLICT(tenant_id,code,channel,locale,version_number) DO NOTHING`,
      [tenantId, code, labels[event.kind]],
    );
    const template = (
      await client.query<{ id: string }>(
        "SELECT id FROM messaging.templates WHERE tenant_id=$1 AND code=$2 AND channel='whatsapp' AND purpose='transactional' AND active AND locale='es' AND version_number=1",
        [tenantId, code],
      )
    ).rows[0];
    if (!template) continue;
    const eventRow = (
      await client.query<{ id: string }>(
        "INSERT INTO audit.outbox_events(tenant_id,event_type,payload,request_id,available_at) VALUES($1,'messaging.dispatch_requested',$2::jsonb,$3,$4) RETURNING id",
        [
          tenantId,
          JSON.stringify({ appointmentId, kind: event.kind }),
          requestId,
          event.due.toISOString(),
        ],
      )
    ).rows[0];
    if (!eventRow) throw new AppError('INTERNAL_ERROR');
    await client.query(
      `INSERT INTO messaging.messages(tenant_id,template_id,customer_id,appointment_id,channel,purpose,dedup_key,recipient_masked,rendered_subject,rendered_body,outbox_event_id,booking_recipient_hash,max_attempts)
      VALUES($1,$2,$3,$4,'whatsapp','transactional',$5,'***',$6,$7,$8,$9,1)`,
      [
        tenantId,
        template.id,
        row.customer_id,
        appointmentId,
        dedup,
        labels[event.kind],
        body,
        eventRow.id,
        bookingWhatsAppRecipientHash(tenantId, phone),
      ],
    );
  }
}
