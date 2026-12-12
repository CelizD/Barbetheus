import { getLogger } from '@/shared/observability';
import { NextResponse } from 'next/server';
import { getMessages, resolveLocale, type Locale } from '@/shared/i18n/messages';
import { createRequestId, type RequestId } from '@/shared/kernel/ids';
import { AppError, type ErrorDetail } from './errors';

export interface ApiMeta {
  readonly requestId: RequestId;
}

export interface ApiSuccessEnvelope<TData> {
  readonly data: TData;
  readonly meta: ApiMeta;
}

export interface CursorPage {
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export interface ApiListEnvelope<TItem> {
  readonly data: readonly TItem[];
  readonly page: CursorPage;
  readonly meta: ApiMeta;
}

export interface ApiErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly details: readonly ErrorDetail[];
    readonly requestId: RequestId;
  };
}

export function extractRequestContext(request: Request): {
  requestId: RequestId;
  locale: Locale;
} {
  return {
    requestId: createRequestId(request.headers.get('x-request-id')),
    locale: resolveLocale(request.headers.get('accept-language')),
  };
}

export function jsonSuccess<TData>(
  data: TData,
  options: {
    requestId: RequestId;
    status?: number;
    headers?: Record<string, string>;
  },
): NextResponse<ApiSuccessEnvelope<TData>> {
  const status = options.status ?? 200;
  return NextResponse.json(
    {
      data,
      meta: { requestId: options.requestId },
    },
    {
      status,
      headers: {
        'X-Request-Id': options.requestId,
        'Cache-Control': 'no-store',
        ...options.headers,
      },
    },
  );
}

export function jsonList<TItem>(
  data: readonly TItem[],
  page: CursorPage,
  options: {
    requestId: RequestId;
    headers?: Record<string, string>;
  },
): NextResponse<ApiListEnvelope<TItem>> {
  return NextResponse.json(
    {
      data,
      page,
      meta: { requestId: options.requestId },
    },
    {
      status: 200,
      headers: {
        'X-Request-Id': options.requestId,
        'Cache-Control': 'no-store',
        ...options.headers,
      },
    },
  );
}

export function jsonError(
  error: unknown,
  options: {
    requestId: RequestId;
    locale: Locale;
    headers?: Record<string, string>;
  },
): NextResponse<ApiErrorEnvelope> {
  const catalog = getMessages(options.locale).errors;
  // Plan/subscription gate raised by the database (core.assert_plan_allows, SQLSTATE P0402).
  if (!(error instanceof AppError) && (error as { code?: unknown } | null)?.code === 'P0402') {
    const raw = error instanceof Error ? error.message : '';
    const [kind, ...rest] = raw.split(':');
    error = new AppError(kind === 'SUSPENDED' ? 'SUBSCRIPTION_INACTIVE' : 'RULE_VIOLATION', {
      details: [{ field: 'subscription', issue: rest.join(':') || raw }],
    });
  }
  if (!(error instanceof AppError)) {
    // Never swallow unexpected failures silently: log type + message only (no payloads/PII).
    getLogger().error('http.unhandled_error', {
      requestId: options.requestId,
      context: {
        name: error instanceof Error ? error.name : typeof error,
        message: error instanceof Error ? error.message : 'non-error thrown',
      },
    });
  }
  const appError = error instanceof AppError ? error : new AppError('INTERNAL_ERROR');

  const localizedMessage = catalog[appError.code];

  return NextResponse.json(
    {
      error: {
        code: appError.code,
        message: localizedMessage,
        details: appError.details,
        requestId: options.requestId,
      },
    },
    {
      status: appError.statusCode,
      headers: {
        'X-Request-Id': options.requestId,
        'Cache-Control': 'no-store',
        ...options.headers,
      },
    },
  );
}
