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
  createPinnedHttpsPost,
  deliverDueWebhooks,
  fanOutWebhookDeliveries,
  pinnedHttpsPost,
  type WebhookDispatchSummary,
  type WebhookPoster,
} from './application/webhook-delivery-service';

export {
  dispatchDueOutbox,
  type DispatchProviders,
  type DispatchSummary,
} from './application/dispatch-service';

export {
  applyDeliveryOutcome,
  createMessageTemplate,
  createTemplateSchema,
  dispatchAttemptSchema,
  enqueueMessage,
  enqueueMessageSchema,
  inboundWebhookPayloadSchema,
  ingestSignedWebhook,
  invalidateAppointmentReminders,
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

export { replaceBookingEmails } from './application/booking-email';

export { queueMvpReceipt } from './application/mvp-receipt';

export { replaceBookingWhatsApp } from './application/booking-whatsapp';
