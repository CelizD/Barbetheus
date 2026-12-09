import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '@/shared/http/errors';
import type { CurrencyCode } from '@/shared/kernel/money';
import type { AdapterHealthCheck, HealthProbe } from '../contracts';

export interface StripeAdapterConfig {
  readonly secretKey?: string | undefined;
  readonly webhookSecret?: string | undefined;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface CreateStripePaymentIntentInput {
  readonly amountMinor: number;
  readonly currency: CurrencyCode;
  readonly tenantId: string;
  readonly saleId: string;
  readonly idempotencyKey: string;
}

export interface StripePaymentIntentResult {
  readonly providerPaymentId: string;
  readonly status: string;
  readonly clientSecret: string | null;
}

export interface CreateStripeRefundInput {
  readonly providerPaymentId: string;
  readonly amountMinor: number;
  readonly idempotencyKey: string;
  readonly reason?: 'duplicate' | 'fraudulent' | 'requested_by_customer';
}

export interface StripePaymentAdapter extends HealthProbe {
  createPaymentIntent(input: CreateStripePaymentIntentInput): Promise<StripePaymentIntentResult>;
  createRefund(
    input: CreateStripeRefundInput,
  ): Promise<{ readonly refundId: string; readonly status: string }>;
}

/**
 * Verifies Stripe `Stripe-Signature` header (`t=<ts>,v1=<hex>`) in constant time
 * with replay window protection (ADR-006, SEC-008).
 */
export function verifyStripeWebhookSignature(params: {
  readonly rawBody: string;
  readonly signatureHeader: string | null;
  readonly webhookSecret: string;
  readonly toleranceSeconds?: number;
  readonly now?: Date;
}): { readonly timestampSeconds: number } {
  if (!params.signatureHeader || !params.webhookSecret) {
    throw new AppError('UNAUTHORIZED', {
      details: [
        { field: 'Stripe-Signature', issue: 'Missing Stripe webhook signature or secret.' },
      ],
    });
  }

  const parts = new Map<string, string>();
  for (const segment of params.signatureHeader.split(',')) {
    const [k, v] = segment.trim().split('=');
    if (k && v) {
      parts.set(k, v);
    }
  }

  const tsRaw = parts.get('t');
  const v1Sig = parts.get('v1');
  const timestampSeconds = Number(tsRaw);
  if (!tsRaw || !v1Sig || !Number.isInteger(timestampSeconds) || timestampSeconds <= 0) {
    throw new AppError('UNAUTHORIZED', {
      details: [{ field: 'Stripe-Signature', issue: 'Malformed Stripe-Signature header.' }],
    });
  }

  const tolerance = params.toleranceSeconds ?? 300;
  const nowSeconds = Math.floor((params.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowSeconds - timestampSeconds) > tolerance) {
    throw new AppError('UNAUTHORIZED', {
      details: [
        { field: 'Stripe-Signature', issue: 'Stripe webhook timestamp outside replay window.' },
      ],
    });
  }

  const expectedHex = createHmac('sha256', params.webhookSecret)
    .update(`${timestampSeconds}.${params.rawBody}`, 'utf8')
    .digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  const providedBuf = Buffer.from(v1Sig, 'utf8');
  if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
    throw new AppError('UNAUTHORIZED', {
      details: [{ field: 'Stripe-Signature', issue: 'Stripe webhook signature mismatch.' }],
    });
  }

  return { timestampSeconds };
}

/**
 * Zero-dependency production Stripe adapter using integer minor units and mandatory Idempotency-Key.
 * Never handles raw card PAN/CVV (PCI-DSS SAQ-A / SECURITY_SPECIFICATION.md).
 */
export function createStripePaymentAdapter(config: StripeAdapterConfig): StripePaymentAdapter {
  const fetcher = config.fetchImpl ?? fetch;
  const timeoutMs = config.timeoutMs ?? 8_000;

  return {
    async checkHealth(): Promise<AdapterHealthCheck> {
      const configured = Boolean(config.secretKey && config.webhookSecret);
      return {
        adapter: 'payments',
        state: configured ? 'ready' : 'unconfigured',
        authority: false,
        detail: configured
          ? 'Stripe secret key and webhook signing secret configured.'
          : 'STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET not configured.',
      };
    },

    async createPaymentIntent(
      input: CreateStripePaymentIntentInput,
    ): Promise<StripePaymentIntentResult> {
      if (!config.secretKey) {
        throw new AppError('SERVICE_UNAVAILABLE', {
          details: [{ issue: 'Stripe payment adapter is not configured.' }],
        });
      }
      if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
        throw new AppError('VALIDATION_ERROR', {
          details: [{ field: 'amountMinor', issue: 'amountMinor must be a positive integer.' }],
        });
      }

      const body = new URLSearchParams({
        amount: String(input.amountMinor),
        currency: input.currency.toLowerCase(),
        'metadata[tenant_id]': input.tenantId,
        'metadata[sale_id]': input.saleId,
      });

      const res = await fetcher('https://api.stripe.com/v1/payment_intents', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.secretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Idempotency-Key': input.idempotencyKey,
        },
        body: body.toString(),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        throw new AppError('SERVICE_UNAVAILABLE', {
          details: [{ issue: `Stripe PaymentIntent request failed with HTTP ${res.status}.` }],
        });
      }

      const json = (await res.json()) as {
        id: string;
        status: string;
        client_secret?: string | null;
      };
      return {
        providerPaymentId: json.id,
        status: json.status,
        clientSecret: json.client_secret ?? null,
      };
    },

    async createRefund(
      input: CreateStripeRefundInput,
    ): Promise<{ readonly refundId: string; readonly status: string }> {
      if (!config.secretKey) {
        throw new AppError('SERVICE_UNAVAILABLE', {
          details: [{ issue: 'Stripe payment adapter is not configured.' }],
        });
      }

      const body = new URLSearchParams({
        payment_intent: input.providerPaymentId,
        amount: String(input.amountMinor),
        reason: input.reason ?? 'requested_by_customer',
      });

      const res = await fetcher('https://api.stripe.com/v1/refunds', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.secretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Idempotency-Key': input.idempotencyKey,
        },
        body: body.toString(),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        throw new AppError('SERVICE_UNAVAILABLE', {
          details: [{ issue: `Stripe Refund request failed with HTTP ${res.status}.` }],
        });
      }

      const json = (await res.json()) as { id: string; status: string };
      return { refundId: json.id, status: json.status };
    },
  };
}
