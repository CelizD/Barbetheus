import { AppError } from '@/shared/http/errors';
import type { AdapterHealthCheck, HealthProbe } from '../contracts';

export interface WhatsAppCloudAdapterConfig {
  readonly accessToken?: string | undefined;
  readonly phoneNumberId?: string | undefined;
  readonly apiVersion?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface SendWhatsAppTemplateInput {
  readonly toE164: string;
  readonly templateName: string;
  readonly languageCode: 'es' | 'en';
  readonly bodyParameters: readonly string[];
}

export interface SendWhatsAppResult {
  readonly outcome: 'sent' | 'retryable_error' | 'permanent_error';
  readonly providerMessageId: string | null;
  readonly errorDetail: string | null;
}

export interface WhatsAppCloudAdapter extends HealthProbe {
  sendTemplateMessage(input: SendWhatsAppTemplateInput): Promise<SendWhatsAppResult>;
}

/**
 * Zero-dependency production WhatsApp Business (Meta Cloud API) adapter.
 * Uses pre-approved templates and classifies HTTP 429/5xx vs 4xx per BR-062.
 */
export function createWhatsAppCloudAdapter(
  config: WhatsAppCloudAdapterConfig,
): WhatsAppCloudAdapter {
  const fetcher = config.fetchImpl ?? fetch;
  const timeoutMs = config.timeoutMs ?? 8_000;
  const apiVersion = config.apiVersion ?? 'v21.0';

  return {
    async checkHealth(): Promise<AdapterHealthCheck> {
      const configured = Boolean(config.accessToken && config.phoneNumberId);
      return {
        adapter: 'messaging',
        state: configured ? 'ready' : 'unconfigured',
        authority: false,
        detail: configured
          ? 'WhatsApp Business Meta Cloud API credentials configured.'
          : 'WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID not configured.',
      };
    },

    async sendTemplateMessage(input: SendWhatsAppTemplateInput): Promise<SendWhatsAppResult> {
      if (!config.accessToken || !config.phoneNumberId) {
        throw new AppError('SERVICE_UNAVAILABLE', {
          details: [{ issue: 'WhatsApp Cloud API adapter is not configured.' }],
        });
      }

      const endpoint = `https://graph.facebook.com/${apiVersion}/${config.phoneNumberId}/messages`;
      try {
        const res = await fetcher(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: input.toE164.replace(/^\+/, ''),
            type: 'template',
            template: {
              name: input.templateName,
              language: { code: input.languageCode === 'es' ? 'es_MX' : 'en_US' },
              components:
                input.bodyParameters.length > 0
                  ? [
                      {
                        type: 'body',
                        parameters: input.bodyParameters.map((text) => ({ type: 'text', text })),
                      },
                    ]
                  : [],
            },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (res.ok) {
          const json = (await res.json()) as { messages?: { id?: string }[] };
          const id = json.messages?.[0]?.id;
          if (typeof id !== 'string' || !id.trim()) {
            return {
              outcome: 'retryable_error',
              providerMessageId: null,
              errorDetail: 'WhatsApp did not return a message identifier.',
            };
          }
          return { outcome: 'sent', providerMessageId: id, errorDetail: null };
        }

        const isRetryable = res.status === 429 || res.status >= 500;
        return {
          outcome: isRetryable ? 'retryable_error' : 'permanent_error',
          providerMessageId: null,
          errorDetail: `WhatsApp Graph API HTTP ${res.status}`,
        };
      } catch (err) {
        return {
          outcome: 'retryable_error',
          providerMessageId: null,
          errorDetail: err instanceof Error ? err.message : 'WhatsApp network timeout',
        };
      }
    },
  };
}
