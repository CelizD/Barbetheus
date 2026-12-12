import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { parseUserId, type RequestId, type TenantId, type UserId } from '@/shared/kernel/ids';
import {
  computeNextRetryAt,
  maskRecipient,
  renderSafeTemplate,
} from '../domain/templates-and-retry';
import { verifyWebhookSignature } from '../domain/webhook-signature';

export const createTemplateSchema = z.object({
  code: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,63}$/),
  channel: z.enum(['email', 'whatsapp', 'sms', 'webhook']),
  purpose: z.enum(['transactional', 'marketing']),
  locale: z.enum(['es', 'en']).default('es'),
  subject: z.string().trim().max(160).default(''),
  bodyTemplate: z.string().trim().min(1).max(2000),
});

export const enqueueMessageSchema = z.object({
  templateCode: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,63}$/),
  channel: z.enum(['email', 'whatsapp', 'sms', 'webhook']),
  locale: z.enum(['es', 'en']).default('es'),
  customerId: z.string().uuid().optional(),
  appointmentId: z.string().uuid().optional(),
  recipient: z.string().trim().min(3).max(160),
  variables: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
  dedupKey: z.string().trim().min(4).max(160).optional(),
  maxAttempts: z.number().int().min(1).max(10).default(5),
});

export const dispatchAttemptSchema = z.object({
  messageId: z.string().uuid(),
  providerName: z.string().trim().min(2).max(60),
  providerMessageId: z.string().trim().min(1).max(120).optional(),
  outcome: z.enum(['sent', 'delivered', 'retryable_error', 'permanent_error']),
  errorDetail: z.string().trim().max(300).optional(),
});

export const inboundWebhookPayloadSchema = z.object({
  externalEventId: z.string().trim().min(4).max(160),
  provider: z.string().trim().min(2).max(60),
  eventType: z.string().trim().min(2).max(100),
  messageId: z.string().uuid().optional(),
  deliveryStatus: z.enum(['delivered', 'failed']).optional(),
  reconciledEntityType: z.string().trim().max(60).optional(),
  reconciledEntityId: z.string().trim().max(120).optional(),
});

export type CreateTemplateInput = z.infer<typeof createTemplateSchema>;
export type EnqueueMessageInput = z.infer<typeof enqueueMessageSchema>;
export type DispatchAttemptInput = z.infer<typeof dispatchAttemptSchema>;

export interface MessagingAuditMeta {
  readonly requestId: RequestId;
  readonly clientIp?: string | null;
}

/**
 * Creates a new active version of a notification template (FR-013, BR-060).
 */
export async function createMessageTemplate(
  pool: Pool,
  actor: VerifiedActorContext,
  input: CreateTemplateInput,
  meta: MessagingAuditMeta,
): Promise<{ readonly id: string; readonly code: string; readonly versionNumber: number }> {
  assertAuthorized(actor, { action: 'messaging.manage', tenantId: actor.tenantId });
  // Validate template body/subject against HTML/script injection immediately
  renderSafeTemplate(input.subject.replace(/\{\{\s*[a-zA-Z0-9_]+\s*\}\}/g, 'sample'), {});
  renderSafeTemplate(input.bodyTemplate.replace(/\{\{\s*[a-zA-Z0-9_]+\s*\}\}/g, 'sample'), {});

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const nextVerRes = await client.query<{ next_ver: number }>(
        `SELECT COALESCE(MAX(version_number), 0) + 1 AS next_ver
         FROM messaging.templates
         WHERE tenant_id = $1 AND code = $2 AND channel = $3 AND locale = $4`,
        [actor.tenantId, input.code, input.channel, input.locale],
      );
      const versionNumber = Number(nextVerRes.rows[0]?.next_ver ?? 1);

      await client.query(
        `UPDATE messaging.templates
         SET active = false
         WHERE tenant_id = $1 AND code = $2 AND channel = $3 AND locale = $4 AND active = true`,
        [actor.tenantId, input.code, input.channel, input.locale],
      );

      const res = await client.query<{ id: string }>(
        `INSERT INTO messaging.templates (
           tenant_id, code, channel, purpose, locale, version_number, subject, body_template, active
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)
         RETURNING id`,
        [
          actor.tenantId,
          input.code,
          input.channel,
          input.purpose,
          input.locale,
          versionNumber,
          input.subject,
          input.bodyTemplate,
        ],
      );
      const id = res.rows[0]?.id;
      if (!id) {
        throw new AppError('INTERNAL_ERROR');
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'messaging.template.created',
        targetType: 'message_template',
        targetId: id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { code: input.code, channel: input.channel, versionNumber },
      });

      return { id, code: input.code, versionNumber };
    },
  );
}

/**
 * Enqueues a notification using active template, respecting marketing opt-out (BR-063),
 * reminder deduplication (BR-061), and transactional outbox (ADR-001).
 */
export async function enqueueMessage(
  pool: Pool,
  actor: VerifiedActorContext,
  input: EnqueueMessageInput,
  meta: MessagingAuditMeta,
): Promise<{
  readonly id: string;
  readonly status: string;
  readonly deduplicated: boolean;
  readonly suppressed: boolean;
  readonly suppressionReason: string | null;
  readonly outboxEventId: string | null;
}> {
  assertAuthorized(actor, { action: 'messaging.manage', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      // BR-061: Deduplicate active reminders by dedup_key
      if (input.dedupKey) {
        const existing = await client.query<{
          id: string;
          status: string;
          suppression_reason: string | null;
          outbox_event_id: string | null;
        }>(
          `SELECT id, status, suppression_reason, outbox_event_id
           FROM messaging.messages
           WHERE tenant_id = $1 AND dedup_key = $2 AND status <> 'invalidated'
           LIMIT 1`,
          [actor.tenantId, input.dedupKey],
        );
        const dup = existing.rows[0];
        if (dup) {
          return {
            id: dup.id,
            status: dup.status,
            deduplicated: true,
            suppressed: dup.status === 'suppressed',
            suppressionReason: dup.suppression_reason,
            outboxEventId: dup.outbox_event_id,
          };
        }
      }

      // Resolve active template (BR-060)
      const tplRes = await client.query<{
        id: string;
        purpose: 'transactional' | 'marketing';
        subject: string;
        body_template: string;
      }>(
        `SELECT id, purpose, subject, body_template
         FROM messaging.templates
         WHERE tenant_id = $1 AND code = $2 AND channel = $3 AND locale = $4 AND active = true
         ORDER BY version_number DESC
         LIMIT 1`,
        [actor.tenantId, input.templateCode, input.channel, input.locale],
      );
      const tpl = tplRes.rows[0];
      if (!tpl) {
        throw new AppError('NOT_FOUND', {
          details: [{ field: 'templateCode', issue: 'Active template not found.' }],
        });
      }

      const renderedSubject = renderSafeTemplate(tpl.subject, input.variables);
      const renderedBody = renderSafeTemplate(tpl.body_template, input.variables);
      const masked = maskRecipient(input.recipient);

      // BR-063: Immediate marketing opt-out enforcement
      let suppressed = false;
      let suppressionReason: string | null = null;
      if (tpl.purpose === 'marketing' && input.customerId && input.channel !== 'webhook') {
        const consentRes = await client.query<{ granted: boolean }>(
          `SELECT granted
           FROM crm.consents
           WHERE tenant_id = $1 AND customer_id = $2 AND channel = $3 AND purpose = 'marketing'
           LIMIT 1`,
          [actor.tenantId, input.customerId, input.channel],
        );
        const granted = consentRes.rows[0]?.granted ?? false;
        if (!granted) {
          suppressed = true;
          suppressionReason = 'marketing_unsubscribed';
        }
      }

      let outboxEventId: string | null = null;
      if (!suppressed) {
        const outboxRes = await client.query<{ id: string }>(
          `INSERT INTO audit.outbox_events (tenant_id, event_type, payload, request_id, status)
           VALUES ($1, 'messaging.dispatch_requested', $2::jsonb, $3, 'pending')
           RETURNING id`,
          [
            actor.tenantId,
            JSON.stringify({
              templateCode: input.templateCode,
              channel: input.channel,
              purpose: tpl.purpose,
              recipientMasked: masked,
              appointmentId: input.appointmentId ?? null,
            }),
            meta.requestId,
          ],
        );
        outboxEventId = outboxRes.rows[0]?.id ?? null;
      }

      const status = suppressed ? 'suppressed' : 'queued';
      const msgRes = await client.query<{ id: string }>(
        `INSERT INTO messaging.messages (
           tenant_id, template_id, customer_id, appointment_id, channel, purpose,
           dedup_key, recipient_masked, rendered_subject, rendered_body,
           status, suppression_reason, max_attempts, outbox_event_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING id`,
        [
          actor.tenantId,
          tpl.id,
          input.customerId ?? null,
          input.appointmentId ?? null,
          input.channel,
          tpl.purpose,
          input.dedupKey ?? null,
          masked,
          renderedSubject,
          renderedBody,
          status,
          suppressionReason,
          input.maxAttempts,
          outboxEventId,
        ],
      );
      const messageId = msgRes.rows[0]?.id;
      if (!messageId) {
        throw new AppError('INTERNAL_ERROR');
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: suppressed ? 'messaging.message.suppressed' : 'messaging.message.queued',
        targetType: 'message',
        targetId: messageId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { channel: input.channel, purpose: tpl.purpose, suppressionReason },
      });

      return {
        id: messageId,
        status,
        deduplicated: false,
        suppressed,
        suppressionReason,
        outboxEventId,
      };
    },
  );
}

/**
 * Invalidates queued reminders inside the caller's tenant transaction (BR-061).
 * Used by booking so reschedule/cancel and invalidation commit atomically. Caller authorizes.
 */
export async function invalidateQueuedAppointmentMessages(
  client: PoolClient,
  tenantId: string,
  appointmentId: string,
): Promise<number> {
  const res = await client.query(
    `UPDATE messaging.messages
     SET status = 'invalidated'
     WHERE tenant_id = $1 AND appointment_id = $2 AND status = 'queued'`,
    [tenantId, appointmentId],
  );
  return res.rowCount ?? 0;
}

/**
 * Invalidates pending/queued reminders for a rescheduled/canceled appointment (BR-061).
 */
export async function invalidateAppointmentReminders(
  pool: Pool,
  actor: VerifiedActorContext,
  appointmentId: string,
  meta: MessagingAuditMeta,
): Promise<{ readonly invalidatedCount: number }> {
  assertAuthorized(actor, { action: 'messaging.manage', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query(
        `UPDATE messaging.messages
         SET status = 'invalidated'
         WHERE tenant_id = $1 AND appointment_id = $2 AND status = 'queued'`,
        [actor.tenantId, appointmentId],
      );
      const invalidatedCount = res.rowCount ?? 0;

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'messaging.reminders.invalidated',
        targetType: 'appointment',
        targetId: appointmentId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { invalidatedCount },
      });

      return { invalidatedCount };
    },
  );
}

export type DeliveryAttemptResult = {
  readonly messageId: string;
  readonly attemptNumber: number;
  readonly status: string;
  readonly nextRetryAt: string | null;
  readonly isPermanentFailure: boolean;
};

/**
 * Core of delivery recording, reusable by the outbox dispatcher (system actor, no RBAC check:
 * callers MUST already run inside a tenant-scoped transaction).
 */
export async function applyDeliveryAttempt(
  client: PoolClient,
  params: {
    readonly tenantId: TenantId;
    readonly actorUserId: UserId;
    readonly input: DispatchAttemptInput;
    readonly meta: MessagingAuditMeta;
  },
): Promise<DeliveryAttemptResult> {
  const { tenantId, actorUserId, input, meta } = params;
  const msgRes = await client.query<{
    id: string;
    status: string;
    attempts: number;
    max_attempts: number;
    outbox_event_id: string | null;
  }>(
    `SELECT id, status, attempts, max_attempts, outbox_event_id
     FROM messaging.messages
     WHERE tenant_id = $1 AND id = $2
     FOR UPDATE`,
    [tenantId, input.messageId],
  );
  const msg = msgRes.rows[0];
  if (!msg) {
    throw new AppError('NOT_FOUND');
  }
  if (msg.status === 'suppressed' || msg.status === 'invalidated' || msg.status === 'failed') {
    throw new AppError('CONFLICT', {
      details: [{ field: 'status', issue: `Message in terminal status: ${msg.status}` }],
    });
  }

  const attemptNumber = msg.attempts + 1;
  await client.query(
    `INSERT INTO messaging.deliveries (
       tenant_id, message_id, attempt_number, provider_name, provider_message_id, outcome, error_detail
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      tenantId,
      msg.id,
      attemptNumber,
      input.providerName,
      input.providerMessageId ?? null,
      input.outcome,
      input.errorDetail ?? null,
    ],
  );

  let newStatus = msg.status;
  let nextRetryAt: Date | null = null;
  let isPermanentFailure = false;

  if (input.outcome === 'sent' || input.outcome === 'delivered') {
    newStatus = input.outcome;
    if (msg.outbox_event_id) {
      await client.query(
        `UPDATE audit.outbox_events
         SET status = 'published', attempts = $3, published_at = now()
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, msg.outbox_event_id, attemptNumber],
      );
    }
  } else {
    isPermanentFailure = input.outcome === 'permanent_error' || attemptNumber >= msg.max_attempts;
    nextRetryAt = computeNextRetryAt({
      attempts: attemptNumber,
      maxAttempts: msg.max_attempts,
      isPermanentFailure,
    });
    newStatus = isPermanentFailure ? 'failed' : 'queued';
    if (msg.outbox_event_id) {
      await client.query(
        `UPDATE audit.outbox_events
         SET status = $3, attempts = $4, available_at = COALESCE($5, available_at)
         WHERE tenant_id = $1 AND id = $2`,
        [
          tenantId,
          msg.outbox_event_id,
          isPermanentFailure ? 'failed' : 'pending',
          attemptNumber,
          nextRetryAt,
        ],
      );
    }
  }

  await client.query(
    `UPDATE messaging.messages
     SET status = $3,
         attempts = $4,
         next_retry_at = $5,
         last_error_code = $6,
         is_permanent_failure = $7
     WHERE tenant_id = $1 AND id = $2`,
    [
      tenantId,
      msg.id,
      newStatus,
      attemptNumber,
      nextRetryAt,
      input.errorDetail ?? null,
      isPermanentFailure,
    ],
  );

  await recordAuditEvent(client, {
    tenantId: tenantId,
    actorUserId: actorUserId,
    action: 'messaging.delivery.recorded',
    targetType: 'message',
    targetId: msg.id,
    outcome: input.outcome === 'sent' || input.outcome === 'delivered' ? 'success' : 'failure',
    requestId: meta.requestId,
    clientIp: meta.clientIp ?? null,
    metadata: {
      attemptNumber,
      providerName: input.providerName,
      outcome: input.outcome,
      isPermanentFailure,
    },
  });

  return {
    messageId: msg.id,
    attemptNumber,
    status: newStatus,
    nextRetryAt: nextRetryAt ? nextRetryAt.toISOString() : null,
    isPermanentFailure,
  };
}

/**
 * Records an immutable delivery attempt and updates retry backoff or permanent failure (BR-062).
 */
export async function recordDeliveryAttempt(
  pool: Pool,
  actor: VerifiedActorContext,
  input: DispatchAttemptInput,
  meta: MessagingAuditMeta,
): Promise<DeliveryAttemptResult> {
  assertAuthorized(actor, { action: 'messaging.manage', tenantId: actor.tenantId });

  return withTenantTransaction(pool, { tenantId: actor.tenantId, userId: actor.userId }, (client) =>
    applyDeliveryAttempt(client, {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      input,
      meta,
    }),
  );
}

const SYSTEM_WEBHOOK_USER_ID = parseUserId('00000000-0000-0000-0000-000000000000');

/**
 * Ingests a signed provider webhook with HMAC-SHA256 replay verification and idempotent
 * reconciliation (ADR-006, SEC-008, TESTING_SPECIFICATION.md).
 */
export async function ingestSignedWebhook(
  pool: Pool,
  params: {
    readonly tenantId: TenantId;
    readonly rawBody: string;
    readonly signatureHeader: string | null;
    readonly timestampHeader: string | null;
    readonly webhookSecret: string;
    readonly requestId: RequestId;
    readonly now?: Date;
  },
): Promise<{
  readonly eventId: string;
  readonly duplicate: boolean;
  readonly status: string;
}> {
  const { payloadHash } = verifyWebhookSignature({
    rawBody: params.rawBody,
    signatureHeader: params.signatureHeader,
    timestampHeader: params.timestampHeader,
    secret: params.webhookSecret,
    tenantId: params.tenantId,
    ...(params.now ? { now: params.now } : {}),
  });

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(params.rawBody);
  } catch {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'body', issue: 'Webhook payload must be valid JSON.' }],
    });
  }

  const parsed = inboundWebhookPayloadSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', {
      details: parsed.error.issues.map((i) => ({
        field: i.path.join('.') || 'body',
        issue: i.message,
      })),
    });
  }
  const payload = parsed.data;

  try {
    return await ingestVerifiedWebhook(pool, params, payload, payloadHash);
  } catch (error) {
    // A correctly signed event for a tenant that does not exist is a sender misconfiguration.
    if ((error as { code?: string }).code === '23503') {
      throw new AppError('NOT_FOUND');
    }
    throw error;
  }
}

async function ingestVerifiedWebhook(
  pool: Pool,
  params: { readonly tenantId: TenantId; readonly requestId: RequestId },
  payload: z.infer<typeof inboundWebhookPayloadSchema>,
  payloadHash: string,
): Promise<{ readonly eventId: string; readonly duplicate: boolean; readonly status: string }> {
  return withTenantTransaction(
    pool,
    { tenantId: params.tenantId, userId: SYSTEM_WEBHOOK_USER_ID },
    async (client) => {
      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO messaging.webhook_events (
         tenant_id, provider, external_event_id, event_type, signature_verified, payload_hash, status
       )
       VALUES ($1, $2, $3, $4, true, $5, 'received')
       ON CONFLICT (tenant_id, provider, external_event_id) DO NOTHING
       RETURNING id`,
        [
          params.tenantId,
          payload.provider,
          payload.externalEventId,
          payload.eventType,
          payloadHash,
        ],
      );

      const insertedId = insertRes.rows[0]?.id;
      if (!insertedId) {
        const existing = await client.query<{ id: string; status: string }>(
          `SELECT id, status
         FROM messaging.webhook_events
         WHERE tenant_id = $1 AND provider = $2 AND external_event_id = $3
         LIMIT 1`,
          [params.tenantId, payload.provider, payload.externalEventId],
        );
        return {
          eventId: existing.rows[0]?.id ?? payload.externalEventId,
          duplicate: true,
          status: existing.rows[0]?.status ?? 'duplicate',
        };
      }

      let finalStatus: 'processed' | 'reconciled' = 'processed';
      let reconciledType = payload.reconciledEntityType ?? null;
      let reconciledId = payload.reconciledEntityId ?? null;

      if (payload.messageId && payload.deliveryStatus) {
        await client.query(
          `UPDATE messaging.messages
         SET status = $3,
             is_permanent_failure = CASE WHEN $3 = 'failed' THEN true ELSE is_permanent_failure END
         WHERE tenant_id = $1 AND id = $2 AND status NOT IN ('suppressed', 'invalidated')`,
          [params.tenantId, payload.messageId, payload.deliveryStatus],
        );
        finalStatus = 'reconciled';
        reconciledType = 'message';
        reconciledId = payload.messageId;
      }

      await client.query(
        `UPDATE messaging.webhook_events
       SET status = $3,
           reconciled_entity_type = $4,
           reconciled_entity_id = $5,
           processed_at = now()
       WHERE tenant_id = $1 AND id = $2`,
        [params.tenantId, insertedId, finalStatus, reconciledType, reconciledId],
      );

      return {
        eventId: insertedId,
        duplicate: false,
        status: finalStatus,
      };
    },
  );
}
