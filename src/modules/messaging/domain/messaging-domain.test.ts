import { describe, expect, it } from 'vitest';
import { AppError } from '@/shared/http/errors';
import {
  buildReminderDedupKey,
  computeNextRetryAt,
  maskRecipient,
  renderSafeTemplate,
} from './templates-and-retry';
import { signWebhookPayload, verifyWebhookSignature } from './webhook-signature';

describe('Phase 11 Messaging & Webhook Domain (BR-060..BR-062, SEC-008)', () => {
  it('renders safe templates and blocks HTML/script injection or missing variables (BR-060)', () => {
    const rendered = renderSafeTemplate(
      'Hola {{customerName}}, tu cita en {{branchName}} es el {{date}}.',
      { customerName: 'Ana', branchName: 'Roma Norte', date: '2026-06-01 10:00' },
    );
    expect(rendered).toBe('Hola Ana, tu cita en Roma Norte es el 2026-06-01 10:00.');

    expect(() => renderSafeTemplate('<script>alert(1)</script>{{name}}', { name: 'Ana' })).toThrow(
      AppError,
    );
    expect(() => renderSafeTemplate('Hola {{name}}', { name: '<img onerror=alert(1)>' })).toThrow(
      AppError,
    );
    expect(() => renderSafeTemplate('Hola {{missing}}', {})).toThrow(AppError);
  });

  it('builds deterministic reminder deduplication keys (BR-061)', () => {
    const key = buildReminderDedupKey('appt-123', 'reminder_24h', '2026-06-01T10');
    expect(key).toBe('appt:appt-123:reminder_24h:2026-06-01t10');
    expect(() => buildReminderDedupKey('appt-123', 'reminder_24h', '!!!')).toThrow(AppError);
  });

  it('computes exponential backoff for retryable errors and stops on permanent or exhausted attempts (BR-062)', () => {
    const now = new Date('2026-06-01T10:00:00.000Z');
    const r1 = computeNextRetryAt({
      attempts: 1,
      maxAttempts: 5,
      isPermanentFailure: false,
      baseDelayMs: 30_000,
      now,
    });
    expect(r1?.toISOString()).toBe('2026-06-01T10:00:30.000Z');

    const r3 = computeNextRetryAt({
      attempts: 3,
      maxAttempts: 5,
      isPermanentFailure: false,
      baseDelayMs: 30_000,
      now,
    });
    expect(r3?.toISOString()).toBe('2026-06-01T10:02:00.000Z');

    expect(
      computeNextRetryAt({ attempts: 1, maxAttempts: 5, isPermanentFailure: true, now }),
    ).toBeNull();
    expect(
      computeNextRetryAt({ attempts: 5, maxAttempts: 5, isPermanentFailure: false, now }),
    ).toBeNull();
  });

  it('masks email and phone recipients without exposing raw PII', () => {
    expect(maskRecipient('carlos@example.com')).toBe('ca***@example.com');
    expect(maskRecipient('+525512345678')).toBe('*********5678');
    expect(maskRecipient('1234')).toBe('****');
  });

  it('verifies valid HMAC-SHA256 webhook signatures and rejects tampered or expired replays (SEC-008)', () => {
    const secret = 'whsec_test_barbetheus_2026';
    const body = JSON.stringify({ eventId: 'evt_1', type: 'message.delivered' });
    const now = new Date('2026-06-01T12:00:00.000Z');
    const ts = Math.floor(now.getTime() / 1000);
    const tenantId = '11111111-1111-4111-8111-111111111111';
    const sig = signWebhookPayload(body, ts, secret, tenantId);

    const verified = verifyWebhookSignature({
      rawBody: body,
      signatureHeader: sig,
      timestampHeader: String(ts),
      secret,
      tenantId,
      now,
    });
    expect(verified.timestampSeconds).toBe(ts);
    expect(verified.payloadHash).toHaveLength(64);

    // Tampered body
    expect(() =>
      verifyWebhookSignature({
        rawBody: `${body} `,
        signatureHeader: sig,
        timestampHeader: String(ts),
        secret,
        tenantId,
        now,
      }),
    ).toThrow(AppError);

    // Expired timestamp (>300s)
    expect(() =>
      verifyWebhookSignature({
        rawBody: body,
        signatureHeader: signWebhookPayload(body, ts - 600, secret, tenantId),
        timestampHeader: String(ts - 600),
        secret,
        tenantId,
        now,
      }),
    ).toThrow(AppError);

    // Same valid signature presented for a different tenant (unsigned X-Tenant-Id swap)
    expect(() =>
      verifyWebhookSignature({
        rawBody: body,
        signatureHeader: sig,
        timestampHeader: String(ts),
        secret,
        tenantId: '22222222-2222-4222-8222-222222222222',
        now,
      }),
    ).toThrow(AppError);

    // Missing header
    expect(() =>
      verifyWebhookSignature({
        rawBody: body,
        signatureHeader: null,
        timestampHeader: String(ts),
        secret,
        tenantId,
        now,
      }),
    ).toThrow(AppError);
  });
});
