import type { Pool } from 'pg';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { parseUserId, type RequestId, type TenantId } from '@/shared/kernel/ids';
import { applyDeliveryAttempt } from './messaging-service';

/** Minimal provider contracts (implemented by src/adapters/resend and src/adapters/whatsapp). */
export interface DispatchOutcome {
  readonly outcome: 'sent' | 'retryable_error' | 'permanent_error';
  readonly providerMessageId: string | null;
  readonly errorDetail: string | null;
}

export interface OutboxEmailSender {
  readonly configured: boolean;
  sendEmail(input: {
    to: string;
    subject: string;
    textBody: string;
    idempotencyKey: string;
  }): Promise<DispatchOutcome>;
}

export interface OutboxWhatsAppSender {
  readonly configured: boolean;
  sendTemplateMessage(input: {
    toE164: string;
    templateName: string;
    languageCode: 'es' | 'en';
    bodyParameters: readonly string[];
  }): Promise<DispatchOutcome>;
}

export interface OutboxDispatcherDeps {
  readonly email: OutboxEmailSender;
  readonly whatsapp: OutboxWhatsAppSender;
  readonly batchSize?: number;
}

export interface OutboxDispatchSummary {
  readonly claimed: number;
  readonly sent: number;
  readonly retried: number;
  readonly failed: number;
  readonly skipped: number;
  readonly noConsumer: number;
}

const SYSTEM_DISPATCHER_USER_ID = parseUserId('00000000-0000-0000-0000-000000000000');
const UNCONFIGURED_RETRY_MS = 15 * 60_000;
const MAX_GENERIC_ATTEMPTS = 5;
const E164 = /^\+[1-9]\d{7,14}$/;

interface ClaimedEvent {
  id: string;
  tenant_id: string;
  event_type: string;
  attempts: number;
  request_id: string;
}

interface MessageRow {
  id: string;
  channel: 'email' | 'whatsapp' | 'sms' | 'webhook';
  purpose: 'transactional' | 'marketing';
  status: string;
  attempts: number;
  customer_id: string | null;
  rendered_subject: string;
  rendered_body: string;
  template_code: string;
  template_locale: 'es' | 'en';
  email: string | null;
  phone: string | null;
  customer_status: string | null;
}

async function finish(
  pool: Pool,
  eventId: string,
  status: 'published' | 'failed' | 'pending',
  attempts: number,
  retryAt: Date | null,
): Promise<void> {
  await pool.query(`SELECT audit.finish_outbox_event($1, $2, $3, $4)`, [
    eventId,
    status,
    attempts,
    retryAt,
  ]);
}

type Tally = { -readonly [K in keyof OutboxDispatchSummary]: number };

/**
 * Dispatches due outbox events (ADR-013). Only `messaging.dispatch_requested` has a real consumer
 * (email via Resend, WhatsApp via Meta Cloud API); other domain events have no subscriber yet and
 * are acknowledged. Delivery attempts are recorded immutably with BR-062 backoff. Contact data is
 * read from the customer at send time, never stored in the outbox (privacy).
 */
export async function dispatchOutboxBatch(
  pool: Pool,
  deps: OutboxDispatcherDeps,
  now: Date = new Date(),
): Promise<OutboxDispatchSummary> {
  const tally: Tally = { claimed: 0, sent: 0, retried: 0, failed: 0, skipped: 0, noConsumer: 0 };
  const claimedRes = await pool.query<ClaimedEvent>(`SELECT * FROM audit.claim_outbox_events($1)`, [
    deps.batchSize ?? 25,
  ]);
  tally.claimed = claimedRes.rows.length;

  for (const event of claimedRes.rows) {
    try {
      if (event.event_type !== 'messaging.dispatch_requested') {
        await finish(pool, event.id, 'published', event.attempts, null);
        tally.noConsumer += 1;
        continue;
      }
      await dispatchMessageEvent(pool, deps, event, tally, now);
    } catch {
      // Unexpected failure (DB blip, adapter bug): back off, never lose the event.
      const attempts = event.attempts + 1;
      const exhausted = attempts >= MAX_GENERIC_ATTEMPTS;
      await finish(
        pool,
        event.id,
        exhausted ? 'failed' : 'pending',
        attempts,
        exhausted ? null : new Date(now.getTime() + 60_000 * 2 ** attempts),
      ).catch(() => undefined);
      tally[exhausted ? 'failed' : 'retried'] += 1;
    }
  }
  return tally;
}

async function dispatchMessageEvent(
  pool: Pool,
  deps: OutboxDispatcherDeps,
  event: ClaimedEvent,
  tally: Tally,
  now: Date,
): Promise<void> {
  const tenantId = event.tenant_id as TenantId;
  const meta = { requestId: event.request_id as RequestId };

  // Phase 1 (tenant tx): load the message and the contact; decide whether to send.
  const prepared = await withTenantTransaction(
    pool,
    { tenantId, userId: SYSTEM_DISPATCHER_USER_ID },
    async (client) => {
      const res = await client.query<MessageRow>(
        `SELECT m.id, m.channel, m.purpose, m.status, m.attempts, m.customer_id,
                m.rendered_subject, m.rendered_body, t.code AS template_code,
                t.locale AS template_locale, c.email, c.phone, c.status AS customer_status
         FROM messaging.messages m
         JOIN messaging.templates t ON t.tenant_id = m.tenant_id AND t.id = m.template_id
         LEFT JOIN crm.customers c ON c.tenant_id = m.tenant_id AND c.id = m.customer_id
         WHERE m.tenant_id = $1 AND m.outbox_event_id = $2
         FOR UPDATE OF m`,
        [tenantId, event.id],
      );
      const msg = res.rows[0];
      if (!msg || msg.status !== 'queued') return { kind: 'skip' as const };

      // BR-063: honour an opt-out given AFTER enqueueing.
      if (msg.purpose === 'marketing' && msg.customer_id && msg.channel !== 'webhook') {
        const consent = await client.query<{ granted: boolean }>(
          `SELECT granted FROM crm.consents
           WHERE tenant_id = $1 AND customer_id = $2 AND channel = $3 AND purpose = 'marketing'
           LIMIT 1`,
          [tenantId, msg.customer_id, msg.channel],
        );
        if (!(consent.rows[0]?.granted ?? false)) {
          await client.query(
            `UPDATE messaging.messages
             SET status = 'suppressed', suppression_reason = 'marketing_unsubscribed'
             WHERE tenant_id = $1 AND id = $2`,
            [tenantId, msg.id],
          );
          return { kind: 'skip' as const };
        }
      }
      return { kind: 'send' as const, msg };
    },
  );

  if (prepared.kind === 'skip') {
    await finish(pool, event.id, 'published', event.attempts, null);
    tally.skipped += 1;
    return;
  }
  const { msg } = prepared;

  // Phase 2: call the provider outside any DB transaction.
  let outcome: DispatchOutcome;
  let providerName: string;
  const attemptNumber = msg.attempts + 1;
  if (msg.customer_status !== 'active') {
    providerName = 'dispatcher';
    outcome = {
      outcome: 'permanent_error',
      providerMessageId: null,
      errorDetail: 'recipient_unavailable',
    };
  } else if (msg.channel === 'email') {
    providerName = 'resend';
    if (!deps.email.configured) return deferUnconfigured(pool, event, tally, now);
    outcome = msg.email
      ? await deps.email.sendEmail({
          to: msg.email,
          subject: msg.rendered_subject,
          textBody: msg.rendered_body,
          idempotencyKey: `msg-${msg.id}-${attemptNumber}`,
        })
      : {
          outcome: 'permanent_error',
          providerMessageId: null,
          errorDetail: 'recipient_unavailable',
        };
  } else if (msg.channel === 'whatsapp') {
    providerName = 'whatsapp';
    if (!deps.whatsapp.configured) return deferUnconfigured(pool, event, tally, now);
    outcome =
      msg.phone && E164.test(msg.phone)
        ? await deps.whatsapp.sendTemplateMessage({
            toE164: msg.phone,
            templateName: msg.template_code.replace(/[^a-z0-9_]/g, '_'),
            languageCode: msg.template_locale,
            bodyParameters: [msg.rendered_body],
          })
        : {
            outcome: 'permanent_error',
            providerMessageId: null,
            errorDetail: 'recipient_unavailable',
          };
  } else {
    providerName = 'dispatcher';
    outcome = {
      outcome: 'permanent_error',
      providerMessageId: null,
      errorDetail: 'channel_not_supported',
    };
  }

  // Phase 3 (tenant tx): immutable delivery record + message/outbox state with BR-062 backoff.
  const result = await withTenantTransaction(
    pool,
    { tenantId, userId: SYSTEM_DISPATCHER_USER_ID },
    (client) =>
      applyDeliveryAttempt(client, {
        tenantId,
        actorUserId: SYSTEM_DISPATCHER_USER_ID,
        meta,
        input: {
          messageId: msg.id,
          providerName,
          outcome: outcome.outcome,
          ...(outcome.providerMessageId ? { providerMessageId: outcome.providerMessageId } : {}),
          ...(outcome.errorDetail ? { errorDetail: outcome.errorDetail.slice(0, 300) } : {}),
        },
      }),
  );
  if (outcome.outcome === 'sent') tally.sent += 1;
  else if (result.isPermanentFailure) tally.failed += 1;
  else tally.retried += 1;
}

/** Channel without credentials: keep the event, retry later, do not burn delivery attempts. */
async function deferUnconfigured(
  pool: Pool,
  event: ClaimedEvent,
  tally: Tally,
  now: Date,
): Promise<void> {
  await finish(
    pool,
    event.id,
    'pending',
    event.attempts,
    new Date(now.getTime() + UNCONFIGURED_RETRY_MS),
  );
  tally.retried += 1;
}
