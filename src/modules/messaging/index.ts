export type MessageChannel = 'email' | 'whatsapp' | 'sms' | 'webhook';

export type DeliveryStatus =
  'queued' | 'sent' | 'delivered' | 'failed' | 'suppressed' | 'invalidated';

export {
  buildReminderDedupKey,
  computeNextRetryAt,
  maskRecipient,
  renderSafeTemplate,
} from './domain/templates-and-retry';

export {
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  hashWebhookPayload,
  signWebhookPayload,
  verifyWebhookSignature,
} from './domain/webhook-signature';

export {
  dispatchOutboxBatch,
  type DispatchOutcome,
  type OutboxDispatchSummary,
  type OutboxDispatcherDeps,
  type OutboxEmailSender,
  type OutboxWhatsAppSender,
} from './application/outbox-dispatcher';

export {
  createMessageTemplate,
  createTemplateSchema,
  dispatchAttemptSchema,
  enqueueMessage,
  enqueueMessageSchema,
  inboundWebhookPayloadSchema,
  ingestSignedWebhook,
  invalidateAppointmentReminders,
  invalidateQueuedAppointmentMessages,
  recordDeliveryAttempt,
  type CreateTemplateInput,
  type DispatchAttemptInput,
  type EnqueueMessageInput,
  type MessagingAuditMeta,
} from './application/messaging-service';

export {
  deactivatePushSubscription,
  registerPushSubscriptionSchema,
  unregisterPushSubscriptionSchema,
  upsertPushSubscription,
} from './application/push-service';
