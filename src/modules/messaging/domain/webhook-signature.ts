import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '@/shared/http/errors';

export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;

/**
 * Computes canonical SHA-256 hex digest of a raw webhook payload for idempotency/audit.
 */
export function hashWebhookPayload(rawBody: string): string {
  return createHash('sha256').update(rawBody, 'utf8').digest('hex');
}

/**
 * Signs a webhook payload using HMAC-SHA256 over `<timestampSeconds>.<tenantId>.<rawBody>`
 * (ADR-006, ADR-015, SEC-008). The tenant is part of the signed content so a captured request
 * cannot be replayed against another tenant and an unsigned `X-Tenant-Id` is never trusted.
 */
export function signWebhookPayload(
  rawBody: string,
  timestampSeconds: number,
  secret: string,
  tenantId: string,
): string {
  const signedContent = `${timestampSeconds}.${tenantId}.${rawBody}`;
  const digest = createHmac('sha256', secret).update(signedContent, 'utf8').digest('hex');
  return `v2=${digest}`;
}

/**
 * Verifies an inbound HMAC-SHA256 webhook signature and timestamp replay window in constant time.
 * Throws UNAUTHORIZED if missing, malformed, expired, or invalid.
 */
export function verifyWebhookSignature(params: {
  readonly rawBody: string;
  readonly signatureHeader: string | null;
  readonly timestampHeader: string | null;
  readonly secret: string;
  readonly tenantId: string;
  readonly toleranceSeconds?: number;
  readonly now?: Date;
}): { readonly timestampSeconds: number; readonly payloadHash: string } {
  const { rawBody, signatureHeader, timestampHeader, secret } = params;
  if (!signatureHeader || !timestampHeader || !secret) {
    throw new AppError('UNAUTHORIZED', {
      details: [{ field: 'X-Webhook-Signature', issue: 'Missing webhook signature or timestamp.' }],
    });
  }

  const timestampSeconds = Number(timestampHeader);
  if (!Number.isInteger(timestampSeconds) || timestampSeconds <= 0) {
    throw new AppError('UNAUTHORIZED', {
      details: [{ field: 'X-Webhook-Timestamp', issue: 'Invalid webhook timestamp.' }],
    });
  }

  const tolerance = params.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
  const nowSeconds = Math.floor((params.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowSeconds - timestampSeconds) > tolerance) {
    throw new AppError('UNAUTHORIZED', {
      details: [
        { field: 'X-Webhook-Timestamp', issue: 'Webhook timestamp outside replay tolerance.' },
      ],
    });
  }

  const expected = signWebhookPayload(rawBody, timestampSeconds, secret, params.tenantId);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(signatureHeader.trim(), 'utf8');

  if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
    throw new AppError('UNAUTHORIZED', {
      details: [{ field: 'X-Webhook-Signature', issue: 'Webhook signature mismatch.' }],
    });
  }

  return {
    timestampSeconds,
    payloadHash: hashWebhookPayload(rawBody),
  };
}
