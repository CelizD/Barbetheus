import type { Pool } from 'pg';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import type { SendEmailInput, SendEmailResult } from '@/adapters/resend/client';
import type { SendWhatsAppResult, SendWhatsAppTemplateInput } from '@/adapters/whatsapp/client';
import { getLogger } from '@/shared/observability';
import { parseTenantId, parseUserId, type RequestId } from '@/shared/kernel/ids';
import { receiptRecipientHash } from './mvp-receipt';
import { fanOutWebhookDeliveries } from './webhook-delivery-service';
import { applyDeliveryOutcome, type DispatchAttemptInput } from './messaging-service';

/** Stable system principal for audit rows written by the background dispatcher. */
const SYSTEM_DISPATCHER_USER_ID = parseUserId('00000000-0000-0000-0000-000000000000');

export interface DispatchProviders {
  readonly email?: { sendEmail(input: SendEmailInput): Promise<SendEmailResult> } | undefined;
  readonly whatsapp?:
    | { sendTemplateMessage(input: SendWhatsAppTemplateInput): Promise<SendWhatsAppResult> }
    | undefined;
}

export interface DispatchSummary {
  readonly claimed: number;
  readonly sent: number;
  readonly retried: number;
  readonly failed: number;
  readonly suppressed: number;
  readonly settledNonMessage: number;
}

interface ClaimedEvent {
  readonly id: string;
  readonly payload: unknown;
  readonly tenant_id: string;
  readonly event_type: string;
}

type Plan =
  | {
      readonly kind: 'send';
      readonly messageId: string;
      readonly channel: 'email' | 'whatsapp';
      readonly to: string;
      readonly subject: string;
      readonly body: string;
      readonly templateCode: string;
      readonly locale: 'es' | 'en';
      readonly attempt: number;
    }
  | { readonly kind: 'skip' }
  | { readonly kind: 'fail'; readonly messageId: string; readonly reason: string };

const MESSAGE_EVENT = 'messaging.dispatch_requested';

/**
 * Claims due outbox events (cross-tenant, lease-based, SKIP LOCKED) and ACTUALLY delivers
 * transactional/marketing messages through the configured providers, recording each attempt with
 * retry/backoff via `applyDeliveryOutcome` (BR-062, BR-063). Marketing consent is re-checked at
 * send time so an opt-out between enqueue and dispatch is honoured immediately.
 */
export async function dispatchDueOutbox(
  pool: Pool,
  providers: DispatchProviders,
  options: {
    readonly requestId: string;
    readonly limit?: number;
    readonly leaseSeconds?: number;
    readonly mvpOnly?: boolean;
  },
): Promise<DispatchSummary> {
  const claimed = await withUnscopedAppTransaction(pool, async (client) => {
    const claimSql = options.mvpOnly
      ? 'SELECT * FROM audit.claim_mvp_due_outbox($1, $2)'
      : 'SELECT * FROM audit.claim_due_outbox($1, $2)';
    const res = await client.query<ClaimedEvent>(claimSql, [
      options.limit ?? 50,
      options.leaseSeconds ?? 300,
    ]);
    return res.rows;
  });

  let sent = 0;
  let retried = 0;
  let failed = 0;
  let suppressed = 0;
  let settledNonMessage = 0;

  for (const event of claimed) {
    const tenantId = parseTenantId(event.tenant_id);
    const ctx = { tenantId, userId: SYSTEM_DISPATCHER_USER_ID };
    try {
      if (event.event_type !== MESSAGE_EVENT) {
        // Fan out to the tenant's subscribed outbound webhooks, then settle the event.
        await withTenantTransaction(pool, ctx, (client) =>
          fanOutWebhookDeliveries(client, {
            tenantId,
            outboxEventId: event.id,
            eventType: event.event_type,
            payload: event.payload,
          }),
        );
        await withUnscopedAppTransaction(pool, async (client) => {
          await client.query('SELECT audit.settle_outbox_event($1, $2)', [event.id, 'published']);
        });
        settledNonMessage += 1;
        continue;
      }

      const plan = await withTenantTransaction(pool, ctx, async (client): Promise<Plan> => {
        const res = await client.query<{
          id: string;
          status: string;
          channel: string;
          purpose: string;
          customer_id: string | null;
          rendered_subject: string;
          rendered_body: string;
          attempts: number;
          template_code: string;
          locale: 'es' | 'en';
          email: string | null;
          phone: string | null;
          customer_status: string | null;
          appointment_status: string | null;
          appointment_start: Date | null;
          notify_email: boolean | null;
          receipt_recipient_hash: string | null;
        }>(
          `SELECT m.id, m.status, m.channel, m.purpose, m.customer_id, m.rendered_subject,
                  m.rendered_body, m.attempts, t.code AS template_code, t.locale,
                  c.email, c.phone, c.status AS customer_status, a.status AS appointment_status, a.start_at AS appointment_start, a.notify_email, m.receipt_recipient_hash
           FROM messaging.messages m
           JOIN messaging.templates t ON t.tenant_id = m.tenant_id AND t.id = m.template_id
           LEFT JOIN crm.customers c ON c.tenant_id = m.tenant_id AND c.id = m.customer_id
           LEFT JOIN booking.appointments a ON a.tenant_id=m.tenant_id AND a.id=m.appointment_id
           WHERE m.tenant_id = $1 AND m.outbox_event_id = $2`,
          [tenantId, event.id],
        );
        const m = res.rows[0];
        if (!m || m.status !== 'queued') return { kind: 'skip' };

        if (m.template_code.startsWith('mvp-booking-')) {
          const reminder = m.template_code === 'mvp-booking-reminder';
          const cancellation = m.template_code === 'mvp-booking-cancelled';
          const eligible =
            m.notify_email &&
            (cancellation
              ? m.appointment_status === 'cancelled'
              : m.appointment_status === 'confirmed') &&
            (!reminder || (m.appointment_start && m.appointment_start.getTime() > Date.now()));
          if (!eligible) {
            await client.query(
              "UPDATE messaging.messages SET status='invalidated' WHERE tenant_id=$1 AND id=$2 AND status='queued'",
              [tenantId, m.id],
            );
            return { kind: 'skip' };
          }
        }
        if (
          m.template_code === 'mvp-receipt' &&
          (!m.email ||
            m.customer_status !== 'active' ||
            m.receipt_recipient_hash !== receiptRecipientHash(tenantId, m.email))
        ) {
          await client.query(
            "UPDATE messaging.messages SET status='invalidated' WHERE tenant_id=$1 AND id=$2 AND status='queued'",
            [tenantId, m.id],
          );
          return { kind: 'skip' };
        }
        if (m.purpose === 'marketing') {
          const consent = await client.query<{ granted: boolean }>(
            `SELECT granted FROM crm.consents
             WHERE tenant_id = $1 AND customer_id = $2 AND channel = $3 AND purpose = 'marketing'
             LIMIT 1`,
            [tenantId, m.customer_id, m.channel],
          );
          if (!(consent.rows[0]?.granted ?? false)) {
            return { kind: 'fail', messageId: m.id, reason: 'marketing_unsubscribed' };
          }
        }

        if (m.channel !== 'email' && m.channel !== 'whatsapp') {
          return { kind: 'fail', messageId: m.id, reason: `unsupported_channel_${m.channel}` };
        }
        const to =
          m.customer_status === 'active' ? (m.channel === 'email' ? m.email : m.phone) : null;
        if (!to) {
          return { kind: 'fail', messageId: m.id, reason: 'recipient_unresolvable' };
        }
        return {
          kind: 'send',
          messageId: m.id,
          channel: m.channel,
          to,
          subject: m.rendered_subject,
          body: m.rendered_body,
          templateCode: m.template_code,
          locale: m.locale,
          attempt: m.attempts + 1,
        };
      });

      if (plan.kind === 'skip') {
        await withUnscopedAppTransaction(pool, async (client) => {
          await client.query('SELECT audit.settle_outbox_event($1, $2)', [event.id, 'published']);
        });
        continue;
      }

      let outcome: DispatchAttemptInput;
      if (plan.kind === 'fail') {
        outcome = {
          messageId: plan.messageId,
          providerName: 'dispatcher',
          outcome: 'permanent_error',
          errorDetail: plan.reason,
        };
      } else if (plan.channel === 'email' && providers.email) {
        const r = await providers.email.sendEmail({
          to: plan.to,
          subject: plan.subject,
          textBody: plan.body,
          idempotencyKey:
            plan.templateCode.startsWith('mvp-booking-') || plan.templateCode === 'mvp-receipt'
              ? `msg-${plan.messageId}`
              : `msg-${plan.messageId}-${plan.attempt}`,
        });
        outcome = {
          messageId: plan.messageId,
          providerName: 'resend',
          outcome: r.outcome,
          ...(r.providerMessageId ? { providerMessageId: r.providerMessageId } : {}),
          ...(r.errorDetail ? { errorDetail: r.errorDetail } : {}),
        };
      } else if (plan.channel === 'whatsapp' && providers.whatsapp) {
        // Pre-approved WhatsApp templates must expose ONE body variable ({{1}}) for the rendered text.
        const r = await providers.whatsapp.sendTemplateMessage({
          toE164: plan.to,
          templateName: plan.templateCode.replace(/[^a-z0-9_]/gu, '_'),
          languageCode: plan.locale,
          bodyParameters: [plan.body],
        });
        outcome = {
          messageId: plan.messageId,
          providerName: 'whatsapp_cloud',
          outcome: r.outcome,
          ...(r.providerMessageId ? { providerMessageId: r.providerMessageId } : {}),
          ...(r.errorDetail ? { errorDetail: r.errorDetail } : {}),
        };
      } else {
        // Provider not configured: retry later instead of losing the message.
        outcome = {
          messageId: plan.messageId,
          providerName: plan.channel === 'email' ? 'resend' : 'whatsapp_cloud',
          outcome: 'retryable_error',
          errorDetail: 'provider_not_configured',
        };
      }

      const result = await withTenantTransaction(pool, ctx, (client) =>
        applyDeliveryOutcome(client, {
          tenantId,
          actorUserId: SYSTEM_DISPATCHER_USER_ID,
          input: outcome,
          meta: { requestId: options.requestId as RequestId, clientIp: null },
        }),
      );
      if (result.status === 'sent' || result.status === 'delivered') sent += 1;
      else if (result.isPermanentFailure) {
        failed += 1;
        if (plan.kind === 'fail' && plan.reason === 'marketing_unsubscribed') suppressed += 1;
      } else retried += 1;
    } catch (error) {
      // Leave the event in 'processing': its lease expires and a later run retries it.
      failed += 1;
      getLogger().error('messaging.dispatch.event_failed', {
        requestId: options.requestId,
        context: { eventId: event.id, message: error instanceof Error ? error.message : 'unknown' },
      });
    }
  }

  return { claimed: claimed.length, sent, retried, failed, suppressed, settledNonMessage };
}
