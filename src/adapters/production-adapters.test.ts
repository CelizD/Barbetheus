import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '@/shared/http/errors';
import { createResendMessagingAdapter } from './resend/client';
import { createStripePaymentAdapter, verifyStripeWebhookSignature } from './stripe/client';
import { createSupabaseAdapter } from './supabase/client';
import { createWebPushAdapter } from './webpush/client';
import { createWhatsAppCloudAdapter } from './whatsapp/client';

describe('Production External Adapters (Supabase, Stripe, Resend)', () => {
  it('Supabase adapter verifies access tokens, routes pooled vs direct DB URLs, and reports health', async () => {
    const unconfigured = createSupabaseAdapter({});
    expect((await unconfigured.checkHealth()).state).toBe('unconfigured');
    expect(() => unconfigured.getConnectionUrls()).toThrow(AppError);
    await expect(unconfigured.verifyAccessToken('tok')).rejects.toThrow(AppError);

    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'usr-1', email: 'a@b.com', aal: 'aal2' }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }));

    const sb = createSupabaseAdapter({
      url: 'https://demo.supabase.co/',
      anonKey: 'anon_test_key',
      pooledDatabaseUrl: 'postgresql://pooler:6543/db',
      directDatabaseUrl: 'postgresql://direct:5432/db',
      fetchImpl: mockFetch,
    });

    expect((await sb.checkHealth()).state).toBe('ready');
    expect(sb.getConnectionUrls()).toEqual({
      runtimePooledUrl: 'postgresql://pooler:6543/db',
      migrationDirectUrl: 'postgresql://direct:5432/db',
    });

    const user = await sb.verifyAccessToken('valid-jwt');
    expect(user).toEqual({ id: 'usr-1', email: 'a@b.com', mfaLevel: 'aal2' });
    await expect(sb.verifyAccessToken('bad-jwt')).rejects.toThrow(AppError);
  });

  it('Stripe adapter creates PaymentIntents and Refunds with Idempotency-Key and verifies webhook signatures', async () => {
    const unconfigured = createStripePaymentAdapter({});
    expect((await unconfigured.checkHealth()).state).toBe('unconfigured');
    await expect(
      unconfigured.createPaymentIntent({
        amountMinor: 35_000,
        currency: 'MXN',
        tenantId: 't1',
        saleId: 's1',
        idempotencyKey: 'idem-12345678',
      }),
    ).rejects.toThrow(AppError);

    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'pi_123',
            status: 'requires_payment_method',
            client_secret: 'cs_1',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 're_123', status: 'succeeded' }), { status: 200 }),
      );

    const stripe = createStripePaymentAdapter({
      secretKey: 'rk_test_barbetheus_unit',
      webhookSecret: 'whsec_stripe_unit_test',
      fetchImpl: mockFetch,
    });

    expect((await stripe.checkHealth()).state).toBe('ready');

    const intent = await stripe.createPaymentIntent({
      amountMinor: 35_000,
      currency: 'MXN',
      tenantId: 't1',
      saleId: 's1',
      idempotencyKey: 'idem-pi-001',
    });
    expect(intent.providerPaymentId).toBe('pi_123');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.stripe.com/v1/payment_intents',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'Idempotency-Key': 'idem-pi-001' }),
      }),
    );

    const refund = await stripe.createRefund({
      providerPaymentId: 'pi_123',
      amountMinor: 10_000,
      idempotencyKey: 'idem-re-001',
    });
    expect(refund).toEqual({ refundId: 're_123', status: 'succeeded' });

    // Stripe webhook signature verification + replay window check
    const rawBody = JSON.stringify({ id: 'evt_stripe_1', type: 'payment_intent.succeeded' });
    const now = new Date('2026-12-09T12:00:00.000Z');
    const ts = Math.floor(now.getTime() / 1000);
    const secret = 'whsec_stripe_unit_test';
    const sigHex = createHmac('sha256', secret).update(`${ts}.${rawBody}`, 'utf8').digest('hex');

    expect(
      verifyStripeWebhookSignature({
        rawBody,
        signatureHeader: `t=${ts},v1=${sigHex}`,
        webhookSecret: secret,
        now,
      }),
    ).toEqual({ timestampSeconds: ts });

    // Tampered signature rejected
    expect(() =>
      verifyStripeWebhookSignature({
        rawBody,
        signatureHeader: `t=${ts},v1=${'0'.repeat(64)}`,
        webhookSecret: secret,
        now,
      }),
    ).toThrow(AppError);

    // Expired timestamp rejected
    expect(() =>
      verifyStripeWebhookSignature({
        rawBody,
        signatureHeader: `t=${ts - 600},v1=${sigHex}`,
        webhookSecret: secret,
        now,
      }),
    ).toThrow(AppError);
  });

  it('Resend adapter sends email with Idempotency-Key and maps 429/5xx vs 4xx per BR-062', async () => {
    const unconfigured = createResendMessagingAdapter({});
    expect((await unconfigured.checkHealth()).state).toBe('unconfigured');
    await expect(
      unconfigured.sendEmail({
        to: 'user@example.com',
        subject: 'Hi',
        textBody: 'Hello',
        idempotencyKey: 'idem-email-0',
      }),
    ).rejects.toThrow(AppError);

    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'email_123' }), { status: 200 }))
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(new Response('invalid recipient', { status: 400 }))
      .mockRejectedValueOnce(new Error('ETIMEDOUT'));

    const resend = createResendMessagingAdapter({
      apiKey: 're_test_key_123',
      fromEmail: 'citas@barbetheus.example',
      fetchImpl: mockFetch,
    });

    expect((await resend.checkHealth()).state).toBe('ready');

    const sent = await resend.sendEmail({
      to: 'cliente@example.com',
      subject: 'Confirmación',
      textBody: 'Tu cita está confirmada.',
      idempotencyKey: 'idem-email-1',
    });
    expect(sent).toEqual({ outcome: 'sent', providerMessageId: 'email_123', errorDetail: null });

    const rateLimited = await resend.sendEmail({
      to: 'cliente@example.com',
      subject: 'Confirmación',
      textBody: 'Tu cita está confirmada.',
      idempotencyKey: 'idem-email-2',
    });
    expect(rateLimited.outcome).toBe('retryable_error');

    const badReq = await resend.sendEmail({
      to: 'bad',
      subject: 'Confirmación',
      textBody: 'Tu cita está confirmada.',
      idempotencyKey: 'idem-email-3',
    });
    expect(badReq.outcome).toBe('permanent_error');

    const netErr = await resend.sendEmail({
      to: 'cliente@example.com',
      subject: 'Confirmación',
      textBody: 'Tu cita está confirmada.',
      idempotencyKey: 'idem-email-4',
    });
    expect(netErr.outcome).toBe('retryable_error');
  });

  it('WhatsApp Cloud API adapter sends template messages and maps 429/5xx vs 4xx per BR-062', async () => {
    const unconfigured = createWhatsAppCloudAdapter({});
    expect((await unconfigured.checkHealth()).state).toBe('unconfigured');
    await expect(
      unconfigured.sendTemplateMessage({
        toE164: '+525512345678',
        templateName: 'appointment_reminder',
        languageCode: 'es',
        bodyParameters: ['Carlos', '14:00'],
      }),
    ).rejects.toThrow(AppError);

    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ messages: [{ id: 'wamid.12345' }] }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(new Response('invalid template', { status: 400 }))
      .mockRejectedValueOnce(new Error('ETIMEDOUT'));

    const wa = createWhatsAppCloudAdapter({
      accessToken: 'wa_test_token',
      phoneNumberId: '1000123456789',
      fetchImpl: mockFetch,
    });

    expect((await wa.checkHealth()).state).toBe('ready');

    const sent = await wa.sendTemplateMessage({
      toE164: '+525512345678',
      templateName: 'appointment_reminder',
      languageCode: 'es',
      bodyParameters: ['Carlos', '14:00'],
    });
    expect(sent).toEqual({ outcome: 'sent', providerMessageId: 'wamid.12345', errorDetail: null });

    const rateLimited = await wa.sendTemplateMessage({
      toE164: '+525512345678',
      templateName: 'appointment_reminder',
      languageCode: 'en',
      bodyParameters: [],
    });
    expect(rateLimited.outcome).toBe('retryable_error');

    const badReq = await wa.sendTemplateMessage({
      toE164: '+525512345678',
      templateName: 'missing_template',
      languageCode: 'es',
      bodyParameters: [],
    });
    expect(badReq.outcome).toBe('permanent_error');

    const netErr = await wa.sendTemplateMessage({
      toE164: '+525512345678',
      templateName: 'appointment_reminder',
      languageCode: 'es',
      bodyParameters: ['Carlos'],
    });
    expect(netErr.outcome).toBe('retryable_error');
  });

  it('Web Push VAPID adapter sends notifications and classifies 410/429/400/network outcomes', async () => {
    const unconfigured = createWebPushAdapter({});
    expect((await unconfigured.checkHealth()).state).toBe('unconfigured');
    await expect(
      unconfigured.sendNotification({
        endpoint: 'https://push.example.com/sub/1',
        title: 'Cita',
        body: 'Confirmada',
      }),
    ).rejects.toThrow(AppError);

    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(new Response('gone', { status: 410 }))
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(new Response('bad request', { status: 400 }))
      .mockRejectedValueOnce(new Error('ETIMEDOUT'));

    const push = createWebPushAdapter({
      publicKey: 'vapid-public-key-test-123456',
      privateKey: 'vapid-private-key-test-123456',
      subject: 'mailto:soporte@barbetheus.example',
      fetchImpl: mockFetch,
    });
    expect((await push.checkHealth()).state).toBe('ready');

    await expect(
      push.sendNotification({ endpoint: 'http://insecure.example/sub', title: 'X', body: 'Y' }),
    ).rejects.toThrow(AppError);

    expect(
      (
        await push.sendNotification({
          endpoint: 'https://push.example.com/sub/1',
          title: 'Cita',
          body: 'Confirmada',
        })
      ).outcome,
    ).toBe('sent');
    expect(
      (
        await push.sendNotification({
          endpoint: 'https://push.example.com/sub/2',
          title: 'Cita',
          body: 'Confirmada',
        })
      ).outcome,
    ).toBe('subscription_expired');
    expect(
      (
        await push.sendNotification({
          endpoint: 'https://push.example.com/sub/3',
          title: 'Cita',
          body: 'Confirmada',
        })
      ).outcome,
    ).toBe('retryable_error');
    expect(
      (
        await push.sendNotification({
          endpoint: 'https://push.example.com/sub/4',
          title: 'Cita',
          body: 'Confirmada',
        })
      ).outcome,
    ).toBe('permanent_error');
    expect(
      (
        await push.sendNotification({
          endpoint: 'https://push.example.com/sub/5',
          title: 'Cita',
          body: 'Confirmada',
        })
      ).outcome,
    ).toBe('retryable_error');
  });
});
