import { describe, expect, it, vi } from 'vitest';
import { createWhatsAppCloudAdapter } from './client';
const message = {
  toE164: '+15550000123',
  templateName: 'test_confirmation',
  languageCode: 'es' as const,
  bodyParameters: [],
};
describe('WhatsApp provider acknowledgement', () => {
  it('does not send anything when credentials are absent', async () => {
    const fetchImpl = vi.fn();
    const adapter = createWhatsAppCloudAdapter({ fetchImpl });
    await expect(adapter.sendTemplateMessage(message)).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('requires a provider message identifier rather than treating an empty response as successful', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ messages: [] }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ messages: [{ id: 'test-message-id' }] }), { status: 200 }),
      );
    const adapter = createWhatsAppCloudAdapter({
      accessToken: 'synthetic-token',
      phoneNumberId: 'test-number',
      fetchImpl,
    });
    expect(await adapter.sendTemplateMessage(message)).toMatchObject({
      outcome: 'retryable_error',
      providerMessageId: null,
    });
    expect(await adapter.sendTemplateMessage(message)).toMatchObject({
      outcome: 'sent',
      providerMessageId: 'test-message-id',
    });
  });
});
