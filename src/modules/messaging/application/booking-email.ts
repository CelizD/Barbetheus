import type { PoolClient } from 'pg';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
type Kind = 'confirmed' | 'rescheduled' | 'cancelled' | 'reminder';

/** Transactional only; no outbound call until the committed outbox is claimed. */
export async function replaceBookingEmails(
  client: PoolClient,
  tenantId: string,
  appointmentId: string,
  requestId: RequestId,
  kind: Exclude<Kind, 'reminder'> | null,
) {
  await client.query(
    "UPDATE messaging.messages SET status='invalidated' WHERE tenant_id=$1 AND appointment_id=$2 AND status='queued' AND dedup_key LIKE 'mvp-booking:%'",
    [tenantId, appointmentId],
  );
  if (!kind) return;
  const res = await client.query<{
    customer_id: string;
    email: string;
    name: string;
    start_at: Date;
    time_zone: string;
    version: number;
    status: string;
  }>(
    `SELECT a.customer_id,c.email,b.name,a.start_at,b.time_zone,a.version,a.status
     FROM booking.appointments a JOIN crm.customers c ON c.tenant_id=a.tenant_id AND c.id=a.customer_id
     JOIN core.branches b ON b.tenant_id=a.tenant_id AND b.id=a.branch_id
     WHERE a.tenant_id=$1 AND a.id=$2 AND a.notify_email AND c.status='active' AND c.deleted_at IS NULL AND c.email IS NOT NULL`,
    [tenantId, appointmentId],
  );
  const row = res.rows[0];
  if (!row) return;
  const when = new Intl.DateTimeFormat('es-MX', {
    timeZone: row.time_zone,
    dateStyle: 'full',
    timeStyle: 'short',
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
    const code = 'mvp-booking-' + event.kind;
    const subject = labels[event.kind];
    const body = subject + '. ' + row.name + ' — ' + when + ' (' + row.time_zone + ').';
    await client.query(
      `INSERT INTO messaging.templates(tenant_id,code,channel,purpose,locale,version_number,subject,body_template)
       VALUES($1,$2,'email','transactional','es',1,$3,'{{body}}') ON CONFLICT(tenant_id,code,channel,locale,version_number) DO NOTHING`,
      [tenantId, code, subject],
    );
    const template = await client.query<{ id: string }>(
      "SELECT id FROM messaging.templates WHERE tenant_id=$1 AND code=$2 AND channel='email' AND locale='es' AND version_number=1",
      [tenantId, code],
    );
    const templateId = template.rows[0]?.id;
    if (!templateId) throw new AppError('INTERNAL_ERROR');
    const outbox = await client.query<{ id: string }>(
      "INSERT INTO audit.outbox_events(tenant_id,event_type,payload,request_id,available_at) VALUES($1,'messaging.dispatch_requested',$2::jsonb,$3,$4) RETURNING id",
      [
        tenantId,
        JSON.stringify({ appointmentId, kind: event.kind }),
        requestId,
        event.due.toISOString(),
      ],
    );
    const outboxId = outbox.rows[0]?.id;
    if (!outboxId) throw new AppError('INTERNAL_ERROR');
    await client.query(
      `INSERT INTO messaging.messages(tenant_id,template_id,customer_id,appointment_id,channel,purpose,dedup_key,recipient_masked,rendered_subject,rendered_body,outbox_event_id)
       VALUES($1,$2,$3,$4,'email','transactional',$5,'***',$6,$7,$8)`,
      [
        tenantId,
        templateId,
        row.customer_id,
        appointmentId,
        'mvp-booking:' + appointmentId + ':' + row.version + ':' + event.kind,
        subject,
        body,
        outboxId,
      ],
    );
  }
}
