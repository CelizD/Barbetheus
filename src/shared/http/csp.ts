/**
 * Strict Content-Security-Policy with a per-request nonce (SECURITY_SPECIFICATION.md §3, SEC-007).
 * Scripts need the nonce ('strict-dynamic' lets trusted scripts load their chunks); no 'unsafe-inline'
 * for scripts. Styles keep 'unsafe-inline' only because React renders inline style attributes;
 * style injection cannot execute code, and the exception is documented in ADR-009.
 */
export function buildContentSecurityPolicy(
  nonce: string,
  options: { readonly dev: boolean },
): string {
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${options.dev ? " 'unsafe-eval'" : ''}`,
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    'upgrade-insecure-requests',
  ].join('; ');
}

export function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}
