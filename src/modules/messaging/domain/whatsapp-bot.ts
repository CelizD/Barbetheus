export type BotIntent = 'book' | 'hours' | 'prices' | 'cancel' | 'status' | 'fallback';

export interface WhatsAppBotRequest {
  readonly shopName: string;
  readonly bookingUrl: string;
  readonly messageText: string;
  readonly openHoursLabel?: string | undefined;
}

export interface WhatsAppBotReply {
  readonly intent: BotIntent;
  readonly replyText: string;
  readonly quickReplies: readonly string[];
}

/**
 * Automated WhatsApp Booking Chatbot intent router (Spanish & English).
 * Produces structured replies and quick-reply buttons ready for Meta Cloud API.
 */
export function evaluateWhatsAppBotMessage(input: WhatsAppBotRequest): WhatsAppBotReply {
  const normalized = input.messageText
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (/\b(cancelar|cancel|reagendar|cambiar cita|reschedule)\b/.test(normalized)) {
    return {
      intent: 'cancel',
      replyText: `Para reagendar o cancelar tu cita en ${input.shopName}, entra a tu portal de cliente aquí: ${input.bookingUrl}/client`,
      quickReplies: ['Ver mi cita', 'Agendar nueva cita', 'Hablar con recepción'],
    };
  }

  if (/\b(precio|precios|costo|cuanto|tarifa|price|prices|menu|servicios)\b/.test(normalized)) {
    return {
      intent: 'prices',
      replyText: `Consulta el catálogo actualizado de servicios y precios de ${input.shopName} y reserva al instante en: ${input.bookingUrl}`,
      quickReplies: ['Reservar ahora', 'Ver horarios', 'Hablar con recepción'],
    };
  }

  if (/\b(horario|horarios|abierto|abren|cierran|ubicacion|hours|open)\b/.test(normalized)) {
    const hours = input.openHoursLabel?.trim() || 'Lunes a Sábado de 09:00 a 20:00';
    return {
      intent: 'hours',
      replyText: `Nuestro horario en ${input.shopName} es: ${hours}. Puedes ver huecos disponibles en tiempo real en: ${input.bookingUrl}`,
      quickReplies: ['Reservar ahora', 'Ver precios'],
    };
  }

  if (/\b(mi cita|estado|puntos|sellos|status|my booking)\b/.test(normalized)) {
    return {
      intent: 'status',
      replyText: `Revisa tus próximas citas, tarjeta de sellos digital y puntos de lealtad en: ${input.bookingUrl}/client`,
      quickReplies: ['Reservar otra cita', 'Hablar con recepción'],
    };
  }

  if (/\b(cita|reservar|agendar|corte|barba|fade|book|appointment)\b/.test(normalized)) {
    return {
      intent: 'book',
      replyText: `¡Con gusto! Reserva tu corte o barba en ${input.shopName} en menos de 2 minutos sin filas aquí: ${input.bookingUrl}`,
      quickReplies: ['Ver horarios', 'Ver precios', 'Mi portal de cliente'],
    };
  }

  return {
    intent: 'fallback',
    replyText: `¡Hola! Soy el asistente de ${input.shopName}. Puedo ayudarte a agendar cita, ver precios, consultar horarios o revisar tus sellos. Reserva aquí: ${input.bookingUrl}`,
    quickReplies: ['Reservar cita', 'Ver precios', 'Ver horarios', 'Mi cita'],
  };
}
