import { AppError } from '@/shared/http/errors';

const HTML_OR_SCRIPT_PATTERN = /<[^>]*>|javascript:|data:|vbscript:|on\w+\s*=/i;
const PLACEHOLDER_PATTERN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

const MAX_BACKOFF_MS = 60 * 60 * 1000; // 1 hour cap

/**
 * Renders a template using explicit string variables while blocking HTML/script injection (BR-060).
 */
export function renderSafeTemplate(
  template: string,
  variables: Readonly<Record<string, string | number>>,
): string {
  if (HTML_OR_SCRIPT_PATTERN.test(template)) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'template', issue: 'HTML or executable content is prohibited (BR-060).' }],
    });
  }

  return template.replace(PLACEHOLDER_PATTERN, (_match, key: string) => {
    const raw = variables[key];
    if (raw === undefined) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: `variables.${key}`, issue: `Missing template variable: ${key}` }],
      });
    }
    const text = String(raw).trim();
    if (HTML_OR_SCRIPT_PATTERN.test(text)) {
      throw new AppError('VALIDATION_ERROR', {
        details: [
          {
            field: `variables.${key}`,
            issue: 'Template variable contains prohibited HTML/script content (BR-060).',
          },
        ],
      });
    }
    return text;
  });
}

/**
 * Builds deterministic reminder deduplication key (BR-061).
 */
export function buildReminderDedupKey(
  appointmentId: string,
  reminderType: 'confirmation' | 'reminder_24h' | 'reminder_2h' | 'cancellation',
  windowKey: string,
): string {
  const cleanWindow = windowKey
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
  if (cleanWindow.length === 0) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'windowKey', issue: 'windowKey must be non-empty alphanumeric.' }],
    });
  }
  return `appt:${appointmentId}:${reminderType}:${cleanWindow}`;
}

/**
 * Computes exponential backoff next retry timestamp (BR-062).
 * Returns null if permanent failure or maxAttempts reached.
 */
export function computeNextRetryAt(params: {
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly isPermanentFailure: boolean;
  readonly baseDelayMs?: number;
  readonly now?: Date;
}): Date | null {
  if (params.isPermanentFailure || params.attempts >= params.maxAttempts) {
    return null;
  }
  const baseMs = params.baseDelayMs ?? 30_000;
  const exponent = Math.max(0, params.attempts - 1);
  const delayMs = Math.min(baseMs * 2 ** exponent, MAX_BACKOFF_MS);
  const nowMs = (params.now ?? new Date()).getTime();
  return new Date(nowMs + delayMs);
}

/**
 * Masks recipient email/phone for safe storage in message logs without leaking raw PII.
 */
export function maskRecipient(recipient: string): string {
  const trimmed = recipient.trim();
  if (trimmed.includes('@')) {
    const [local = '', domain = ''] = trimmed.split('@');
    const prefix = local.slice(0, 2);
    return `${prefix}***@${domain}`;
  }
  if (trimmed.length <= 4) {
    return '****';
  }
  return `${'*'.repeat(trimmed.length - 4)}${trimmed.slice(-4)}`;
}
