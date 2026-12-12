import type { Money } from '@/shared/kernel/money';

export const SUPPORTED_LOCALES = ['es', 'en'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'es';

export const messages = {
  es: {
    app: {
      name: 'BARBETHEUS',
      tagline: 'Sistema modular de gestión para barberías',
      skipToContent: 'Saltar al contenido principal',
      phaseBadge: 'v1.3 · Plataforma operativa',
      statusTitle: 'Estado de la plataforma',
      statusDescription:
        'Monolito modular Next.js y TypeScript estricto con observabilidad, contratos OpenAPI 3.1, internacionalización y tokens de diseño accesibles.',
      modulesTitle: 'Dominios del monolito modular',
      modulesDescription:
        'Cada módulo expone un contrato público explícito y prohíbe importaciones internas cruzadas.',
      healthLabel: 'Salud de API',
      healthValue: 'Operativa (/api/v1/health)',
      readinessLabel: 'Preparación',
      readinessValue: 'Verificable (/api/v1/ready)',
      localeLabel: 'Idioma',
      currencyLabel: 'Monedas v1.0',
      currencyValue: 'MXN y USD (unidades menores enteras)',
    },
    states: {
      loading: 'Cargando información...',
      empty: 'No hay registros disponibles en este momento.',
      offline: 'Sin conexión. Las acciones críticas requieren conexión con el servidor.',
      forbidden: 'No tienes permiso para ver o ejecutar esta acción.',
      error: 'Ocurrió un problema inesperado. Inténtalo de nuevo.',
    },
    errors: {
      VALIDATION_ERROR: 'La solicitud contiene datos con formato inválido.',
      UNAUTHORIZED: 'Se requiere autenticación válida para continuar.',
      FORBIDDEN: 'No cuentas con permisos suficientes para esta operación.',
      MFA_REQUIRED: 'Esta operación requiere verificación de segundo factor (MFA).',
      REAUTH_REQUIRED: 'Esta operación sensible requiere reautenticación reciente.',
      SUBSCRIPTION_INACTIVE:
        'La suscripción está suspendida o cancelada; regulariza el pago para continuar. Tus datos se conservan.',
      NOT_FOUND: 'El recurso solicitado no existe o no está disponible.',
      CONFLICT: 'La operación entró en conflicto con el estado actual.',
      SLOT_UNAVAILABLE: 'El horario seleccionado ya no está disponible.',
      INVALID_STATE_TRANSITION: 'La transición de estado solicitada no está permitida.',
      IDEMPOTENCY_MISMATCH: 'La clave de idempotencia ya fue usada con una solicitud diferente.',
      RULE_VIOLATION: 'La operación incumple una regla de negocio vigente.',
      RATE_LIMITED: 'Se alcanzó el límite de solicitudes. Inténtalo más tarde.',
      SERVICE_UNAVAILABLE: 'El servicio no está disponible temporalmente.',
      INTERNAL_ERROR: 'Ocurrió un error interno. Conserva el identificador de solicitud.',
    },
  },
  en: {
    app: {
      name: 'BARBETHEUS',
      tagline: 'Modular barbershop management platform',
      skipToContent: 'Skip to main content',
      phaseBadge: 'Phase 01 · Base architecture active',
      statusTitle: 'Platform status',
      statusDescription:
        'Strict TypeScript Next.js modular monolith with structured observability, OpenAPI 3.1 contracts, localization, and accessible design tokens.',
      modulesTitle: 'Modular monolith domains',
      modulesDescription:
        'Each module exposes an explicit public contract and forbids cross-module internal imports.',
      healthLabel: 'API health',
      healthValue: 'Operational (/api/v1/health)',
      readinessLabel: 'Readiness',
      readinessValue: 'Verifiable (/api/v1/ready)',
      localeLabel: 'Language',
      currencyLabel: 'v1.0 currencies',
      currencyValue: 'MXN and USD (integer minor units)',
    },
    states: {
      loading: 'Loading information...',
      empty: 'No records are available right now.',
      offline: 'Offline. Critical actions require a server connection.',
      forbidden: 'You do not have permission to view or perform this action.',
      error: 'An unexpected problem occurred. Please try again.',
    },
    errors: {
      VALIDATION_ERROR: 'The request contains invalid data.',
      UNAUTHORIZED: 'Valid authentication is required to continue.',
      FORBIDDEN: 'You do not have sufficient permissions for this operation.',
      MFA_REQUIRED: 'This operation requires multi-factor authentication (MFA).',
      REAUTH_REQUIRED: 'This sensitive operation requires recent reauthentication.',
      SUBSCRIPTION_INACTIVE:
        'The subscription is suspended or canceled; settle payment to continue. Your data is preserved.',
      NOT_FOUND: 'The requested resource does not exist or is not accessible.',
      CONFLICT: 'The operation conflicted with the current state.',
      SLOT_UNAVAILABLE: 'The selected time slot is no longer available.',
      INVALID_STATE_TRANSITION: 'The requested state transition is not permitted.',
      IDEMPOTENCY_MISMATCH: 'The idempotency key was already used with a different payload.',
      RULE_VIOLATION: 'The operation violates an active business rule.',
      RATE_LIMITED: 'Rate limit exceeded. Please try again later.',
      SERVICE_UNAVAILABLE: 'The service is temporarily unavailable.',
      INTERNAL_ERROR: 'An internal error occurred. Keep your request identifier for support.',
    },
  },
} as const;

export type ErrorCodeKey = keyof (typeof messages)['es']['errors'];

export function resolveLocale(acceptLanguage?: string | null): Locale {
  if (!acceptLanguage) {
    return DEFAULT_LOCALE;
  }
  const normalized = acceptLanguage.toLowerCase();
  const segments = normalized.split(',');
  for (const segment of segments) {
    const tag = segment.trim().split(';')[0]?.trim();
    if (!tag) continue;
    if (tag === 'en' || tag.startsWith('en-')) return 'en';
    if (tag === 'es' || tag.startsWith('es-')) return 'es';
  }
  return DEFAULT_LOCALE;
}

export function getMessages(locale: Locale) {
  return messages[locale];
}

export function formatMoney(money: Money, locale: Locale = DEFAULT_LOCALE): string {
  const intlLocale = locale === 'es' ? 'es-MX' : 'en-US';
  return new Intl.NumberFormat(intlLocale, {
    style: 'currency',
    currency: money.currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(money.amount / 100);
}
