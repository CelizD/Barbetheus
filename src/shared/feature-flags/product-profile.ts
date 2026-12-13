export type ProductProfile = 'legacy' | 'mvp';

/**
 * Server-controlled release profile. Existing deployments stay unchanged until the MVP is
 * explicitly enabled after its acceptance gates. This is not a substitute for authorization.
 */
export function resolveProductProfile(value: string | undefined): ProductProfile {
  if (value === undefined || value === 'legacy') return 'legacy';
  if (value === 'mvp') return 'mvp';
  throw new Error('BARBETHEUS_PRODUCT_PROFILE must be legacy or mvp.');
}

const MVP_API_PATHS: readonly RegExp[] = [
  /^\/api\/v1\/(health|ready)$/,
  /^\/api\/v1\/iam\/(login|logout|me|recovery|sessions|mfa|reauth|webauthn)$/,
  /^\/api\/v1\/memberships(?:\/[^/]+)?$/,
  /^\/api\/v1\/audit\/events$/,
  /^\/api\/v1\/branches\/[^/]+\/(hours|closures|resources)$/,
  /^\/api\/v1\/services(?:\/[^/]+\/versions)?$/,
  /^\/api\/v1\/staff$/,
  /^\/api\/v1\/mvp\/(settings|catalog|agenda|commissions|reports)$/,
  /^\/api\/v1\/mvp\/cash(?:\/(open|close|checkout))?$/,
  /^\/api\/v1\/mvp\/customers(?:\/(?:search|barbers|[^/]+(?:\/notes)?))?$/,
  /^\/api\/v1\/availability$/,
  /^\/api\/v1\/appointments(?:\/[^/]+\/(cancel|reschedule|status))?$/,
  /^\/api\/v1\/customers\/retention(?:\/(settings|preference|action))?$/,
  /^\/api\/v1\/customers(?:\/[^/]+\/(consents|anonymize|export))?$/,
  /^\/api\/v1\/sales(?:\/[^/]+\/(payments|receipt|refunds))?$/,
  /^\/api\/v1\/cash-sessions(?:\/[^/]+\/close)?$/,
  /^\/api\/v1\/commission-(plans|calculations|batches)$/,
  /^\/api\/v1\/public\/[^/]+\/(catalog|availability|appointments)$/,
  /^\/api\/v1\/subscriptions(?:\/check)?$/,
  /^\/api\/v1\/superadmin\/(tenants|audit)$/,
  /^\/api\/v1\/cron\/dispatch-outbox$/,
];

const MVP_DEFERRED_PAGES: readonly RegExp[] = [
  /^\/(onboarding|marketplace|kiosk|tv|billing)(?:\/|$)/,
  /^\/book\/[^/]+\/client(?:\/|$)/,
];

/** Limit the MVP HTTP surface. Unknown v1 endpoints are denied until explicitly reviewed. */
export function isMvpRouteAvailable(pathname: string, method: string): boolean {
  const path = pathname.replace(/\/+$/, '') || '/';

  if (/^\/api\/v1(?:\/|$)/.test(path)) {
    if (path === '/api/v1/owner/growth') return method === 'GET' || method === 'POST';
    if (path === '/api/v1/customers/retention' || path === '/api/v1/customers/retention/action')
      return method === 'POST';
    if (
      path === '/api/v1/customers/retention/settings' ||
      path === '/api/v1/customers/retention/preference'
    )
      return method === 'PUT';
    // Legacy customer intake bypasses the MVP duplicate controls.
    if (path === '/api/v1/customers' || path === '/api/v1/reports') return false;
    // Subscription changes belong exclusively to the private platform administration API.
    if (/^\/api\/v1\/subscriptions(?:\/check)?$/.test(path))
      return method === 'GET' || method === 'HEAD';
    // Only the atomic MVP checkout and cash API can post MVP financial records.
    if (
      /^\/api\/v1\/(sales|cash-sessions|commission-(plans|calculations|batches))(?:\/|$)/.test(path)
    )
      return false;
    if (path === '/api/v1/mvp/reports' || path === '/api/v1/superadmin/audit')
      return method === 'GET';
    if (path === '/api/v1/superadmin/tenants') return method === 'GET' || method === 'POST';
    // A single existing location remains readable. Do not create more locations in MVP.
    if (path === '/api/v1/branches') return method === 'GET' || method === 'HEAD';
    if (
      /^\/api\/v1\/(services(?:\/.*)?|branches\/[^/]+\/(hours|closures|resources))$/.test(path) &&
      !['GET', 'HEAD'].includes(method)
    )
      return false;
    return MVP_API_PATHS.some((rule) => rule.test(path));
  }

  return !MVP_DEFERRED_PAGES.some((rule) => rule.test(path));
}
