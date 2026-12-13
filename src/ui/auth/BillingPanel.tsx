'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { SAAS_PLAN_CATALOG, type SaasPlanCode } from '@/modules/core/domain/subscription';
import { callBarbetheusApi, type ApiCallResult } from '@/ui/admin/api-client';
import { Badge, type BadgeTone } from '@/ui/components/Badge';
import { loadActiveSession, type ActiveStaffSession } from './session-store';

type Status = 'trialing' | 'active' | 'past_due' | 'suspended' | 'canceled';

interface SubscriptionData {
  readonly planCode: SaasPlanCode;
  readonly status: Status;
  readonly effectiveStatus: Status;
  readonly cancelAtPeriodEnd: boolean;
  readonly hasProviderSubscription: boolean;
  readonly pendingCheckout?: { readonly planCode: SaasPlanCode; readonly expiresAt: string };
  readonly maxBranches: number;
  readonly maxStaff: number;
  readonly currentPeriodEnd: string;
  readonly retentionUntil: string | null;
  readonly usage: { readonly activeBranches: number; readonly activeStaff: number };
  readonly overLimit: { readonly branches: boolean; readonly staff: boolean };
}

const PLANS: readonly SaasPlanCode[] = ['starter', 'growth', 'enterprise'];
const RANK: Record<SaasPlanCode, number> = { starter: 1, growth: 2, enterprise: 3 };

const COPY = {
  es: {
    title: 'Plan y facturación',
    subtitle: 'Tu suscripción, uso del plan y método de pago.',
    langToggle: 'EN',
    noSession: 'No hay una sesión activa en esta pestaña.',
    goLogin: 'Iniciar sesión',
    loading: 'Cargando suscripción…',
    loadFailed: 'No se pudo consultar tu suscripción.',
    loadForbidden:
      'Tu sesión no tiene permiso para consultar la suscripción. Verifica que estés en la cuenta del propietario.',
    loadMfa: 'Verifica el segundo factor de tu cuenta para consultar la suscripción.',
    loadReauth: 'Confirma tu identidad nuevamente para consultar la suscripción.',
    loadExpired: 'Tu sesión expiró. Inicia sesión nuevamente.',
    retry: 'Reintentar',
    status: {
      trialing: 'Prueba gratuita',
      active: 'Activa',
      past_due: 'Pago pendiente',
      suspended: 'Suspendida',
      canceled: 'Cancelada',
    },
    renewsOn: 'Próxima renovación / vencimiento',
    trialEnds: 'La prueba termina el',
    retention: 'Tus datos se conservan hasta el',
    cancelsAtEnd: 'Se cancelará al terminar el periodo.',
    usageTitle: 'Uso del plan',
    branches: 'Sucursales',
    staff: 'Personal',
    overLimit: 'Superas el límite de tu plan; no podrás crear más hasta ajustar el plan.',
    bannerPastDue:
      'No pudimos cobrar tu último pago. Actualiza tu método de pago antes de que se suspenda la cuenta.',
    bannerSuspended:
      'Tu cuenta está suspendida: puedes consultar y exportar tus datos, pero no registrar nuevas operaciones. Elige un plan para reactivar.',
    bannerTrialEnded: 'Tu prueba terminó. Elige un plan para continuar.',
    plansTitle: 'Planes',
    perMonth: '/mes',
    upToBranches: (n: number) => `Hasta ${n} ${n === 1 ? 'sucursal' : 'sucursales'}`,
    upToStaff: (n: number) => `Hasta ${n} personas`,
    current: 'Plan actual',
    choose: 'Elegir este plan',
    manage: 'Administrar pago y facturas',
    cancelTitle: 'Cancelar suscripción',
    cancelHelp: 'Tus datos no se borran; se conservan según la política de retención.',
    cancelBtn: 'Cancelar suscripción',
    cancelConfirm: 'Confirmar cancelación',
    cancelKeep: 'Mantener',
    canceledOk: 'Suscripción cancelada.',
    reauth: 'Esta acción requiere MFA y confirmar tu contraseña recientemente.',
    reauthLink: 'Ir a seguridad de la cuenta',
    notConfigured: 'La facturación aún no está configurada para este plan.',
    conflict:
      'Hay un pago o suscripción por verificar. Si ya tienes una suscripción, usa “Administrar pago y facturas”. Si falta confirmar un pago, no vuelvas a pagarlo.',
    pendingTitle: 'Pago por confirmar',
    pendingHelp:
      'Ya existe una sesión de pago para este plan. Verifica su estado antes de iniciar otra contratación.',
    resume: 'Continuar / verificar pago',
    forbidden: 'Solo el propietario puede administrar la facturación.',
    failed: 'No se pudo completar la operación.',
    redirecting: 'Redirigiendo al pago seguro…',
    back: 'Volver a mi estación',
  },
  en: {
    title: 'Plan & billing',
    subtitle: 'Your subscription, plan usage and payment method.',
    langToggle: 'ES',
    noSession: 'There is no active session in this tab.',
    goLogin: 'Sign in',
    loading: 'Loading subscription…',
    loadFailed: 'Your subscription could not be retrieved.',
    loadForbidden:
      'Your session cannot view the subscription. Check that you are signed into the owner account.',
    loadMfa: 'Verify your second factor to view the subscription.',
    loadReauth: 'Confirm your identity again to view the subscription.',
    loadExpired: 'Your session has expired. Sign in again.',
    retry: 'Retry',
    status: {
      trialing: 'Free trial',
      active: 'Active',
      past_due: 'Payment due',
      suspended: 'Suspended',
      canceled: 'Canceled',
    },
    renewsOn: 'Next renewal / expiry',
    trialEnds: 'The trial ends on',
    retention: 'Your data is kept until',
    cancelsAtEnd: 'It will be canceled at the end of the period.',
    usageTitle: 'Plan usage',
    branches: 'Branches',
    staff: 'Staff',
    overLimit: 'You exceed your plan limit; you cannot add more until you adjust the plan.',
    bannerPastDue:
      'We could not charge your last payment. Update your payment method before the account is suspended.',
    bannerSuspended:
      'Your account is suspended: you can view and export your data but not record new operations. Choose a plan to reactivate.',
    bannerTrialEnded: 'Your trial has ended. Choose a plan to continue.',
    plansTitle: 'Plans',
    perMonth: '/month',
    upToBranches: (n: number) => `Up to ${n} ${n === 1 ? 'branch' : 'branches'}`,
    upToStaff: (n: number) => `Up to ${n} people`,
    current: 'Current plan',
    choose: 'Choose this plan',
    manage: 'Manage payment & invoices',
    cancelTitle: 'Cancel subscription',
    cancelHelp: 'Your data is not deleted; it is kept under the retention policy.',
    cancelBtn: 'Cancel subscription',
    cancelConfirm: 'Confirm cancellation',
    cancelKeep: 'Keep it',
    canceledOk: 'Subscription canceled.',
    reauth: 'This action requires MFA and a recent password confirmation.',
    reauthLink: 'Go to account security',
    notConfigured: 'Billing is not configured for this plan yet.',
    conflict:
      'There is a payment or subscription to verify. If already linked, use Manage payment & invoices; do not pay twice.',
    pendingTitle: 'Payment to verify',
    pendingHelp: 'A checkout already exists for this plan. Check it before starting a new one.',
    resume: 'Resume / verify payment',
    forbidden: 'Only the owner can manage billing.',
    failed: 'The operation could not be completed.',
    redirecting: 'Redirecting to secure payment…',
    back: 'Back to my workspace',
  },
} as const;

const TONE: Record<Status, BadgeTone> = {
  trialing: 'neutral',
  active: 'success',
  past_due: 'warning',
  suspended: 'danger',
  canceled: 'danger',
};

function formatMoney(minor: number, locale: 'es' | 'en'): string {
  // Display only: amounts are stored and computed in integer minor units.
  return new Intl.NumberFormat(locale === 'es' ? 'es-MX' : 'en-US', {
    style: 'currency',
    currency: 'MXN',
    maximumFractionDigits: 0,
  }).format(minor / 100);
}

function formatDate(iso: string, locale: 'es' | 'en'): string {
  return new Intl.DateTimeFormat(locale === 'es' ? 'es-MX' : 'en-US', {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(new Date(iso));
}

function isSafeRedirect(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      ['checkout.stripe.com', 'billing.stripe.com'].includes(u.hostname) &&
      !u.username &&
      !u.password &&
      !u.port
    );
  } catch {
    return false;
  }
}

export function BillingPanel({
  initialLocale = 'es',
  navigate = (url: string) => window.location.assign(url),
}: {
  readonly initialLocale?: 'es' | 'en';
  readonly navigate?: (url: string) => void;
}) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const [session, setSession] = useState<ActiveStaffSession | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [sub, setSub] = useState<SubscriptionData | null>(null);
  const [loadError, setLoadError] = useState<ApiCallResult<unknown> | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [message, setMessage] = useState<{
    tone: 'ok' | 'error';
    text: string;
    reauth?: boolean;
  } | null>(null);
  const t = COPY[locale];

  const load = useCallback(
    async (active: ActiveStaffSession) => {
      setLoadError(null);
      const res = await callBarbetheusApi<SubscriptionData>({
        path: '/subscriptions',
        method: 'GET',
        session: active,
        locale: initialLocale,
      });
      if (res.ok && res.data) setSub(res.data);
      else {
        setSub(null);
        setLoadError(res);
      }
    },
    [initialLocale],
  );

  useEffect(() => {
    const active = loadActiveSession();
    setSession(active);
    setLoaded(true);
    if (active) void load(active);
  }, [load]);

  function fail(res: ApiCallResult<unknown>) {
    if (res.errorCode === 'REAUTH_REQUIRED' || res.errorCode === 'MFA_REQUIRED') {
      setMessage({ tone: 'error', text: t.reauth, reauth: true });
    } else if (res.status === 503) {
      setMessage({ tone: 'error', text: t.notConfigured });
    } else if (res.status === 409) {
      setMessage({ tone: 'error', text: t.conflict });
    } else if (res.status === 403) {
      setMessage({ tone: 'error', text: t.forbidden });
    } else {
      setMessage({ tone: 'error', text: t.failed });
    }
  }

  async function redirectTo(path: string, body?: unknown) {
    if (!session) return;
    setBusy(true);
    setMessage(null);
    const res = await callBarbetheusApi<{ url: string }>({
      path,
      method: 'POST',
      session,
      locale,
      ...(body !== undefined ? { body } : {}),
    });
    if (res.ok && isSafeRedirect(res.data?.url)) {
      setMessage({ tone: 'ok', text: t.redirecting });
      navigate(res.data.url);
      return;
    }
    setBusy(false);
    fail(res);
  }

  async function handleCancel() {
    if (!session || !sub) return;
    setBusy(true);
    setMessage(null);
    const res = await callBarbetheusApi<SubscriptionData>({
      path: '/subscriptions',
      method: 'PUT',
      session,
      locale,
      body: { planCode: sub.planCode, status: 'canceled', reason: 'tenant_canceled' },
    });
    setBusy(false);
    setConfirmCancel(false);
    if (res.ok && res.data) {
      setSub(res.data);
      setMessage({ tone: 'ok', text: t.canceledOk });
    } else {
      fail(res);
    }
  }

  const loadSecurity =
    loadError?.errorCode === 'MFA_REQUIRED' || loadError?.errorCode === 'REAUTH_REQUIRED';
  const loadErrorText =
    loadError?.errorCode === 'MFA_REQUIRED'
      ? t.loadMfa
      : loadError?.errorCode === 'REAUTH_REQUIRED'
        ? t.loadReauth
        : loadError?.status === 401
          ? t.loadExpired
          : loadError?.status === 403
            ? t.loadForbidden
            : t.loadFailed;

  const effective = sub?.effectiveStatus ?? 'trialing';
  const trialExpired = sub?.status === 'trialing' && effective === 'suspended';
  const shownStatus: Status = sub ? effective : 'trialing';
  const blocked = effective === 'suspended' || effective === 'canceled';
  const canCancel = Boolean(sub && !sub.hasProviderSubscription && sub.status !== 'canceled');

  return (
    <div className="bt-shell">
      <header className="bt-header">
        <div>
          <h1 className="bt-brand">{t.title}</h1>
          <p className="bt-tagline">{t.subtitle}</p>
        </div>
        <div className="bt-row">
          <button
            type="button"
            className="bt-btn bt-btn-ghost"
            onClick={() => setLocale(locale === 'es' ? 'en' : 'es')}
          >
            {t.langToggle}
          </button>
        </div>
      </header>

      <main id="main-content" className="bt-auth-container">
        {loaded && !session ? (
          <section className="bt-auth-card">
            <p role="alert" className="bt-alert">
              {t.noSession}
            </p>
            <Link href="/login" className="bt-btn bt-btn-primary">
              {t.goLogin}
            </Link>
          </section>
        ) : loadError ? (
          <section className="bt-auth-card bt-stack">
            <p role="alert" className="bt-alert">
              {loadErrorText}
            </p>
            {loadError.requestId && (
              <p className="bt-tagline">
                {locale === 'es' ? 'Referencia' : 'Reference'}: {loadError.requestId}
              </p>
            )}
            {loadSecurity && (
              <Link href="/security" className="bt-btn">
                {t.reauthLink}
              </Link>
            )}
            {loadError.status === 401 && (
              <Link href="/login" className="bt-btn">
                {t.goLogin}
              </Link>
            )}
            <button
              className="bt-btn bt-btn-primary"
              type="button"
              onClick={() => session && void load(session)}
            >
              {t.retry}
            </button>
          </section>
        ) : !sub ? (
          <p role="status">{t.loading}</p>
        ) : (
          <div className="bt-auth-card bt-stack">
            {effective === 'past_due' ? (
              <p role="alert" className="bt-alert">
                {t.bannerPastDue}
              </p>
            ) : null}
            {blocked ? (
              <p role="alert" className="bt-alert">
                {trialExpired ? t.bannerTrialEnded : t.bannerSuspended}
              </p>
            ) : null}

            <section aria-labelledby="bill-status">
              <h2 id="bill-status" className="bt-section-title">
                {SAAS_PLAN_CATALOG[sub.planCode].code.toUpperCase()}
              </h2>
              <div className="bt-row" style={{ gap: '8px' }}>
                <Badge tone={TONE[shownStatus]}>{t.status[shownStatus]}</Badge>
                {sub.cancelAtPeriodEnd ? <Badge tone="warning">{t.cancelsAtEnd}</Badge> : null}
              </div>
              <p className="bt-tagline">
                {sub.status === 'trialing' ? t.trialEnds : t.renewsOn}:{' '}
                <time dateTime={sub.currentPeriodEnd}>
                  {formatDate(sub.currentPeriodEnd, locale)}
                </time>
              </p>
              {sub.retentionUntil ? (
                <p className="bt-tagline">
                  {t.retention}{' '}
                  <time dateTime={sub.retentionUntil}>
                    {formatDate(sub.retentionUntil, locale)}
                  </time>
                </p>
              ) : null}
            </section>

            <section aria-labelledby="bill-usage">
              <h2 id="bill-usage" className="bt-section-title">
                {t.usageTitle}
              </h2>
              <ul>
                <li>
                  {t.branches}: {sub.usage.activeBranches} / {sub.maxBranches}
                </li>
                <li>
                  {t.staff}: {sub.usage.activeStaff} / {sub.maxStaff}
                </li>
              </ul>
              {sub.overLimit.branches || sub.overLimit.staff ? (
                <p role="alert" className="bt-alert">
                  {t.overLimit}
                </p>
              ) : null}
            </section>

            {sub.pendingCheckout && !sub.hasProviderSubscription && (
              <section className="bt-card bt-stack" role="status">
                <h2 className="bt-section-title">
                  {t.pendingTitle} · {sub.pendingCheckout.planCode.toUpperCase()}
                </h2>
                <p>{t.pendingHelp}</p>
                <button
                  className="bt-btn bt-btn-primary"
                  disabled={busy}
                  type="button"
                  onClick={() =>
                    void redirectTo('/subscriptions/checkout', {
                      planCode: sub.pendingCheckout!.planCode,
                    })
                  }
                >
                  {t.resume}
                </button>
              </section>
            )}
            <section aria-labelledby="bill-plans">
              <h2 id="bill-plans" className="bt-section-title">
                {t.plansTitle}
              </h2>
              <div className="bt-stack">
                {PLANS.map((code) => {
                  const plan = SAAS_PLAN_CATALOG[code];
                  const isCurrent = code === sub.planCode && sub.status === 'active';
                  const isUpgradeOrReactivate =
                    RANK[code] > RANK[sub.planCode] || sub.status !== 'active';
                  return (
                    <article
                      key={code}
                      aria-labelledby={`plan-${code}`}
                      className="bt-card"
                      data-testid={`plan-${code}`}
                    >
                      <h3 id={`plan-${code}`}>{code.toUpperCase()}</h3>
                      <p>
                        {formatMoney(plan.monthlyPriceMinor, locale)}
                        {t.perMonth}
                      </p>
                      <p className="bt-tagline">
                        {t.upToBranches(plan.maxBranches)} · {t.upToStaff(plan.maxStaff)}
                      </p>
                      {isCurrent ? (
                        <Badge tone="success">{t.current}</Badge>
                      ) : isUpgradeOrReactivate &&
                        !sub.hasProviderSubscription &&
                        (!sub.pendingCheckout ||
                          Date.parse(sub.pendingCheckout.expiresAt) <= Date.now()) ? (
                        <button
                          type="button"
                          className="bt-btn bt-btn-primary"
                          disabled={busy}
                          onClick={() =>
                            void redirectTo('/subscriptions/checkout', { planCode: code })
                          }
                        >
                          {t.choose}
                        </button>
                      ) : null}
                    </article>
                  );
                })}
              </div>
              {sub.hasProviderSubscription ? (
                <button
                  type="button"
                  className="bt-btn"
                  disabled={busy}
                  onClick={() => void redirectTo('/subscriptions/portal')}
                >
                  {t.manage}
                </button>
              ) : null}
            </section>

            {canCancel ? (
              <section aria-labelledby="bill-cancel">
                <h2 id="bill-cancel" className="bt-section-title">
                  {t.cancelTitle}
                </h2>
                <p className="bt-tagline">{t.cancelHelp}</p>
                {confirmCancel ? (
                  <div className="bt-row" style={{ gap: '8px' }}>
                    <button
                      type="button"
                      className="bt-btn bt-btn-primary"
                      disabled={busy}
                      onClick={() => void handleCancel()}
                    >
                      {t.cancelConfirm}
                    </button>
                    <button
                      type="button"
                      className="bt-btn bt-btn-ghost"
                      onClick={() => setConfirmCancel(false)}
                    >
                      {t.cancelKeep}
                    </button>
                  </div>
                ) : (
                  <button type="button" className="bt-btn" onClick={() => setConfirmCancel(true)}>
                    {t.cancelBtn}
                  </button>
                )}
              </section>
            ) : null}

            <div aria-live="polite">
              {message ? (
                <p
                  role={message.tone === 'error' ? 'alert' : 'status'}
                  className={message.tone === 'error' ? 'bt-alert' : 'bt-tagline'}
                >
                  {message.text}{' '}
                  {message.reauth ? (
                    <Link href="/security" className="bt-link">
                      {t.reauthLink}
                    </Link>
                  ) : null}
                </p>
              ) : null}
            </div>

            <Link href="/admin" className="bt-link">
              {t.back}
            </Link>
          </div>
        )}
      </main>
    </div>
  );
}
