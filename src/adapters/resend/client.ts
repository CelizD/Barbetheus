import { AppError } from '@/shared/http/errors';
import type { AdapterHealthCheck, HealthProbe } from '../contracts';

export interface ResendAdapterConfig {
  readonly apiKey?: string | undefined;
  readonly fromEmail?: string | undefined;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface SendEmailInput {
  readonly to: string;
  readonly subject: string;
  readonly textBody: string;
  readonly idempotencyKey: string;
}

export interface SendEmailResult {
  readonly outcome: 'sent' | 'retryable_error' | 'permanent_error';
  readonly providerMessageId: string | null;
  readonly errorDetail: string | null;
}

export interface ResendMessagingAdapter extends HealthProbe {
  sendEmail(input: SendEmailInput): Promise<SendEmailResult>;
}

/**
 * Production Resend transactional email adapter mapping HTTP status codes cleanly
 * to BR-062 retryable vs permanent delivery outcomes.
 */
export function createResendMessagingAdapter(config: ResendAdapterConfig): ResendMessagingAdapter {
  const fetcher = config.fetchImpl ?? fetch;
  const timeoutMs = config.timeoutMs ?? 8_000;

  return {
    async checkHealth(): Promise<AdapterHealthCheck> {
      const configured = Boolean(config.apiKey && config.fromEmail);
      return {
        adapter: 'messaging',
        state: configured ? 'ready' : 'unconfigured',
        authority: false,
        detail: configured
          ? 'Resend API key and sender address configured.'
          : 'RESEND_API_KEY / RESEND_FROM_EMAIL not configured.',
      };
    },

    async sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
      if (!config.apiKey || !config.fromEmail) {
        throw new AppError('SERVICE_UNAVAILABLE', {
          details: [{ issue: 'Resend messaging adapter is not configured.' }],
        });
      }

      try {
        const res = await fetcher('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': input.idempotencyKey,
          },
          body: JSON.stringify({
            from: config.fromEmail,
            to: [input.to],
            subject: input.subject,
            text: input.textBody,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (res.ok) {
          const json = (await res.json()) as { id?: string };
          return {
            outcome: 'sent',
            providerMessageId: json.id ?? null,
            errorDetail: null,
          };
        }

        // BR-062: 429 and 5xx are retryable with exponential backoff; 4xx are permanent failures
        const isRetryable = res.status === 429 || res.status >= 500;
        return {
          outcome: isRetryable ? 'retryable_error' : 'permanent_error',
          providerMessageId: null,
          errorDetail: `Resend HTTP ${res.status}`,
        };
      } catch (err) {
        return {
          outcome: 'retryable_error',
          providerMessageId: null,
          errorDetail: err instanceof Error ? err.message : 'Resend network timeout',
        };
      }
    },
  };
}
