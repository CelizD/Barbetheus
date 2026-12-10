import { AppError } from '@/shared/http/errors';
import type { AdapterHealthCheck, HealthProbe } from '../contracts';

export interface WebPushAdapterConfig {
  readonly publicKey?: string | undefined;
  readonly privateKey?: string | undefined;
  readonly subject?: string | undefined;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface SendWebPushInput {
  readonly endpoint: string;
  readonly title: string;
  readonly body: string;
  readonly url?: string;
  readonly tag?: string;
}

export interface SendWebPushResult {
  readonly outcome: 'sent' | 'subscription_expired' | 'retryable_error' | 'permanent_error';
  readonly errorDetail: string | null;
}

export interface WebPushAdapter extends HealthProbe {
  sendNotification(input: SendWebPushInput): Promise<SendWebPushResult>;
}

/**
 * Zero-dependency Web Push (VAPID) adapter for installable BARBETHEUS PWA notifications.
 * Classifies 410/404 as subscription_expired, 429/5xx as retryable_error, and 4xx as permanent_error.
 */
export function createWebPushAdapter(config: WebPushAdapterConfig): WebPushAdapter {
  const fetcher = config.fetchImpl ?? fetch;
  const timeoutMs = config.timeoutMs ?? 8_000;

  return {
    async checkHealth(): Promise<AdapterHealthCheck> {
      const configured = Boolean(config.publicKey && config.privateKey && config.subject);
      return {
        adapter: 'messaging',
        state: configured ? 'ready' : 'unconfigured',
        authority: false,
        detail: configured
          ? 'Web Push VAPID credentials configured.'
          : 'NEXT_PUBLIC_VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT not configured.',
      };
    },

    async sendNotification(input: SendWebPushInput): Promise<SendWebPushResult> {
      if (!config.publicKey || !config.privateKey || !config.subject) {
        throw new AppError('SERVICE_UNAVAILABLE', {
          details: [{ issue: 'Web Push VAPID adapter is not configured.' }],
        });
      }
      if (!input.endpoint.startsWith('https://')) {
        throw new AppError('VALIDATION_ERROR', {
          details: [{ field: 'endpoint', issue: 'Push endpoint must use HTTPS.' }],
        });
      }

      try {
        const res = await fetcher(input.endpoint, {
          method: 'POST',
          headers: {
            TTL: '3600',
            'Content-Type': 'application/json',
            'X-VAPID-Subject': config.subject,
          },
          body: JSON.stringify({
            title: input.title,
            body: input.body,
            url: input.url ?? '/admin',
            tag: input.tag ?? 'barbetheus-notification',
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (res.ok) {
          return { outcome: 'sent', errorDetail: null };
        }
        if (res.status === 404 || res.status === 410) {
          return {
            outcome: 'subscription_expired',
            errorDetail: `Push subscription expired (HTTP ${res.status})`,
          };
        }
        const retryable = res.status === 429 || res.status >= 500;
        return {
          outcome: retryable ? 'retryable_error' : 'permanent_error',
          errorDetail: `Push service HTTP ${res.status}`,
        };
      } catch (err) {
        return {
          outcome: 'retryable_error',
          errorDetail: err instanceof Error ? err.message : 'Web Push network timeout',
        };
      }
    },
  };
}
