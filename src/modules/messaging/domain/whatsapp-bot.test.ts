import { describe, expect, it } from 'vitest';
import { evaluateWhatsAppBotMessage } from './whatsapp-bot';

describe('WhatsApp Automated Booking Chatbot', () => {
  const base = {
    shopName: 'Barbería Norte',
    bookingUrl: 'https://barbetheus.app/book/barberia-norte',
  };

  it('routes booking, prices, hours, cancel, status, and fallback intents accurately', () => {
    expect(
      evaluateWhatsAppBotMessage({ ...base, messageText: 'Quiero agendar un fade hoy' }).intent,
    ).toBe('book');
    expect(
      evaluateWhatsAppBotMessage({ ...base, messageText: '¿Cuánto cuesta el corte?' }).intent,
    ).toBe('prices');
    expect(
      evaluateWhatsAppBotMessage({
        ...base,
        messageText: '¿A qué hora abren?',
        openHoursLabel: 'Mar-Dom 10:00-20:00',
      }),
    ).toMatchObject({
      intent: 'hours',
      replyText: expect.stringContaining('Mar-Dom 10:00-20:00'),
    });
    expect(
      evaluateWhatsAppBotMessage({ ...base, messageText: 'Necesito cancelar mi cita' }).intent,
    ).toBe('cancel');
    expect(
      evaluateWhatsAppBotMessage({ ...base, messageText: 'Cuántos sellos tengo?' }).intent,
    ).toBe('status');
    expect(evaluateWhatsAppBotMessage({ ...base, messageText: 'Hola buenas tardes' }).intent).toBe(
      'fallback',
    );
  });
});
