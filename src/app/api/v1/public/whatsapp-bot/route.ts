import { z } from 'zod';
import { evaluateWhatsAppBotMessage } from '@/modules/messaging/domain/whatsapp-bot';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

const botSchema = z.object({
  shopName: z.string().trim().min(2).max(120),
  bookingUrl: z
    .string()
    .trim()
    .url()
    .refine((u) => u.startsWith('https://'), { message: 'bookingUrl must use https.' }),
  messageText: z.string().trim().min(1).max(1000),
  openHoursLabel: z.string().trim().max(160).optional(),
});

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }
    const parsed = botSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    const reply = evaluateWhatsAppBotMessage(parsed.data);
    return jsonSuccess({ reply }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
