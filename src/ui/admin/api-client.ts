export interface AdminSessionCredentials {
  readonly tenantId: string;
  /**
   * Only for a manually pasted token (dev/ops). Normal sign-ins use the HttpOnly `bt_session`
   * cookie, which JavaScript never sees; the browser attaches it automatically.
   */
  readonly bearerToken?: string;
  readonly branchId?: string;
}

export interface ApiCallResult<T> {
  readonly ok: boolean;
  readonly status: number;
  readonly data?: T;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly errorFields?: readonly string[];
  readonly requestId?: string;
}

/**
 * Typed client for BARBETHEUS /api/v1/* endpoints.
 * Keeps bearer credentials strictly in memory (NEVER localStorage/IndexedDB per OFFLINE_ARCHITECTURE.md §7).
 */
export async function callBarbetheusApi<T>(params: {
  readonly path: string;
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH';
  readonly session: AdminSessionCredentials;
  readonly locale: 'es' | 'en';
  readonly body?: unknown;
  readonly idempotencyKey?: string;
  readonly ifMatch?: string;
  readonly fetchImpl?: typeof fetch;
}): Promise<ApiCallResult<T>> {
  const fetcher = params.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    'X-Tenant-Id': params.session.tenantId,
    'Accept-Language': params.locale,
  };
  if (params.session.bearerToken) {
    headers.Authorization = `Bearer ${params.session.bearerToken}`;
  }
  if (params.session.branchId) {
    headers['X-Branch-Id'] = params.session.branchId;
  }
  if (params.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (params.idempotencyKey) {
    headers['Idempotency-Key'] = params.idempotencyKey;
  }
  if (params.ifMatch) {
    headers['If-Match'] = params.ifMatch;
  }

  try {
    const res = await fetcher(`/api/v1${params.path}`, {
      method: params.method,
      headers,
      credentials: 'same-origin',
      ...(params.body !== undefined ? { body: JSON.stringify(params.body) } : {}),
    });

    const json = (await res.json()) as {
      data?: T;
      meta?: { requestId?: string };
      error?: {
        code?: string;
        message?: string;
        requestId?: string;
        details?: readonly { field?: string }[];
      };
    };

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        errorCode: json.error?.code ?? 'HTTP_ERROR',
        errorMessage: json.error?.message ?? `HTTP ${res.status}`,
        ...(Array.isArray(json.error?.details)
          ? {
              errorFields: json.error.details.flatMap((d) =>
                typeof d?.field === 'string' ? [d.field] : [],
              ),
            }
          : {}),
        ...(json.error?.requestId ? { requestId: json.error.requestId } : {}),
      };
    }

    return {
      ok: true,
      status: res.status,
      ...(json.data !== undefined ? { data: json.data } : {}),
      ...(json.meta?.requestId ? { requestId: json.meta.requestId } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      errorCode: 'NETWORK_ERROR',
      errorMessage: err instanceof Error ? err.message : 'Network error',
    };
  }
}

/**
 * Formats integer minor units with explicit ISO currency using Intl (never floating-point math).
 */
export function formatMinorMoney(
  minor: number,
  currency: 'MXN' | 'USD',
  locale: 'es' | 'en',
): string {
  const major = minor / 100;
  return new Intl.NumberFormat(locale === 'es' ? 'es-MX' : 'en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(major);
}
