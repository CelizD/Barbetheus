import { createHmac } from 'node:crypto';
import type { PoolClient } from 'pg';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import type { CurrencyCode } from '@/shared/kernel/money';

export function receiptRecipientHash(tenantId: string, email: string) {
  return createHmac('sha256', getServerEnv().TENANT_HASH_SALT)
    .update('receipt:' + tenantId + ':' + email.trim().toLowerCase())
    .digest('hex');
}

/** Consent is specific to this ticket and original address; no provider call in a sale transaction. */
export async function queueMvpReceipt(
  client: PoolClient,
  tenantId: string,
  input: {
    saleId: string;
    appointmentId: string;
    customerId: string;
    email: string;
    branchName: string;
    serviceName: string;
    currency: CurrencyCode;
    totalMinor: number;
    tipMinor: number;
    method: string;
    requestId: RequestId;
  },
) {
  const code = 'mvp-receipt';
  const subject = 'Recibo de servicio';
  const money = (amount: number) =>
    new Intl.NumberFormat('es-MX', {
      style: 'currency',
      currency: input.currency,
      currencyDisplay: 'code',
    }).format(amount / 100);
  const methods: Record<string, string> = {
    cash: 'Efectivo',
    card: 'Tarjeta externa',
    transfer: 'Transferencia',
  };
  const body = [
    input.branchName,
    'Recibo de servicio (no fiscal)',
    'Folio: ' + input.saleId,
    'Servicio: ' + input.serviceName,
    'Servicio: ' + money(input.totalMinor),
    'Propina: ' + money(input.tipMinor),
    'Total recibido: ' + money(input.totalMinor + input.tipMinor),
    'Método: ' + (methods[input.method] ?? input.method),
  ].join('\n');
  await client.query(
    `INSERT INTO messaging.templates(tenant_id,code,channel,purpose,locale,version_number,subject,body_template)
    VALUES($1,$2,'email','transactional','es',1,$3,'{{body}}') ON CONFLICT(tenant_id,code,channel,locale,version_number) DO NOTHING`,
    [tenantId, code, subject],
  );
  const template = (
    await client.query<{ id: string }>(
      "SELECT id FROM messaging.templates WHERE tenant_id=$1 AND code=$2 AND channel='email' AND locale='es' AND version_number=1",
      [tenantId, code],
    )
  ).rows[0]?.id;
  if (!template) throw new AppError('INTERNAL_ERROR');
  const event = (
    await client.query<{ id: string }>(
      "INSERT INTO audit.outbox_events(tenant_id,event_type,payload,request_id) VALUES($1,'messaging.dispatch_requested',$2::jsonb,$3) RETURNING id",
      [tenantId, JSON.stringify({ saleId: input.saleId, kind: 'receipt' }), input.requestId],
    )
  ).rows[0]?.id;
  if (!event) throw new AppError('INTERNAL_ERROR');
  await client.query(
    `INSERT INTO messaging.messages(tenant_id,template_id,customer_id,appointment_id,channel,purpose,dedup_key,recipient_masked,rendered_subject,rendered_body,outbox_event_id,receipt_recipient_hash)
    VALUES($1,$2,$3,$4,'email','transactional',$5,'***',$6,$7,$8,$9)`,
    [
      tenantId,
      template,
      input.customerId,
      input.appointmentId,
      'mvp-receipt:' + input.saleId,
      subject,
      body,
      event,
      receiptRecipientHash(tenantId, input.email),
    ],
  );
}
