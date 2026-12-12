import type { ErrorCodeKey } from '@/shared/i18n/messages';

export interface ErrorDetail {
  readonly field?: string;
  readonly issue: string;
}

export const ERROR_HTTP_STATUS: Record<ErrorCodeKey, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  MFA_REQUIRED: 403,
  REAUTH_REQUIRED: 403,
  SUBSCRIPTION_INACTIVE: 402,
  NOT_FOUND: 404,
  CONFLICT: 409,
  SLOT_UNAVAILABLE: 409,
  INVALID_STATE_TRANSITION: 409,
  IDEMPOTENCY_MISMATCH: 409,
  RULE_VIOLATION: 422,
  RATE_LIMITED: 429,
  SERVICE_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
};

export class AppError extends Error {
  readonly code: ErrorCodeKey;
  readonly statusCode: number;
  readonly details: readonly ErrorDetail[];

  constructor(
    code: ErrorCodeKey,
    options?: { message?: string; details?: readonly ErrorDetail[] },
  ) {
    super(options?.message ?? code);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = ERROR_HTTP_STATUS[code];
    this.details = options?.details ?? [];
  }
}
