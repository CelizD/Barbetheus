'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { callBarbetheusApi } from '@/ui/admin/api-client';
import { Badge } from '@/ui/components/Badge';
import { loadActiveSession, type ActiveStaffSession } from './session-store';

const COPY = {
  es: {
    title: 'Seguridad de la cuenta',
    subtitle: 'Verificación en dos pasos (TOTP) y reautenticación para acciones sensibles.',
    noSession: 'No hay una sesión activa en esta pestaña.',
    goLogin: 'Iniciar sesión',
    langToggle: 'EN',
    statusTitle: 'Estado',
    enrolled: 'Autenticador activo',
    notEnrolled: 'Sin autenticador',
    sessionMfaOk: 'Esta sesión está verificada con MFA',
    sessionMfaNo: 'Esta sesión aún no tiene MFA',
    reauthTitle: '1. Confirma tu contraseña',
    reauthHelp: 'Necesario para activar el autenticador o realizar acciones sensibles.',
    password: 'Contraseña',
    reauthBtn: 'Confirmar contraseña',
    reauthOk: 'Contraseña confirmada.',
    enrollTitle: '2. Activa el autenticador',
    beginBtn: 'Generar clave',
    secretLabel: 'Clave secreta (agrégala en tu app de autenticación)',
    uriLabel: 'Enlace otpauth',
    secretWarn: 'Se muestra una sola vez. No la compartas.',
    codeLabel: 'Código de 6 dígitos',
    confirmBtn: 'Verificar y activar',
    enrollOk: 'Autenticador activado. Esta sesión ya cuenta con MFA.',
    invalidCode: 'Ingresa un código numérico de 6 dígitos.',
    rateLimited: 'Demasiados intentos. Espera unos minutos.',
    failed: 'No se pudo completar la operación.',
    reauthNeeded: 'Confirma tu contraseña primero (paso 1).',
    backWorkspace: 'Volver a mi estación',
    billing: 'Plan y facturación',
  },
  en: {
    title: 'Account security',
    subtitle: 'Two-step verification (TOTP) and re-authentication for sensitive actions.',
    noSession: 'There is no active session in this tab.',
    goLogin: 'Sign in',
    langToggle: 'ES',
    statusTitle: 'Status',
    enrolled: 'Authenticator active',
    notEnrolled: 'No authenticator',
    sessionMfaOk: 'This session is MFA-verified',
    sessionMfaNo: 'This session has no MFA yet',
    reauthTitle: '1. Confirm your password',
    reauthHelp: 'Required to enable the authenticator or run sensitive actions.',
    password: 'Password',
    reauthBtn: 'Confirm password',
    reauthOk: 'Password confirmed.',
    enrollTitle: '2. Enable the authenticator',
    beginBtn: 'Generate key',
    secretLabel: 'Secret key (add it to your authenticator app)',
    uriLabel: 'otpauth link',
    secretWarn: 'Shown only once. Do not share it.',
    codeLabel: '6-digit code',
    confirmBtn: 'Verify and enable',
    enrollOk: 'Authenticator enabled. This session now has MFA.',
    invalidCode: 'Enter a 6-digit numeric code.',
    rateLimited: 'Too many attempts. Wait a few minutes.',
    failed: 'The operation could not be completed.',
    reauthNeeded: 'Confirm your password first (step 1).',
    backWorkspace: 'Back to my workspace',
    billing: 'Plan & billing',
  },
} as const;

interface MfaStatus {
  readonly enrolled: boolean;
  readonly sessionMfaVerified: boolean;
}

export function AccountSecurity({
  initialLocale = 'es',
}: {
  readonly initialLocale?: 'es' | 'en';
}) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const [session, setSession] = useState<ActiveStaffSession | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [password, setPassword] = useState('');
  const [enrollment, setEnrollment] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const t = COPY[locale];

  useEffect(() => {
    const active = loadActiveSession();
    setSession(active);
    setLoaded(true);
    if (!active) return;
    void callBarbetheusApi<MfaStatus>({
      path: '/iam/mfa',
      method: 'GET',
      session: active,
      locale: initialLocale,
    }).then((res) => {
      if (res.ok && res.data) setStatus(res.data);
    });
  }, [initialLocale]);

  function describeFailure(result: { status: number; errorCode?: string | undefined }): string {
    if (result.status === 429) return t.rateLimited;
    if (result.errorCode === 'REAUTH_REQUIRED') return t.reauthNeeded;
    return t.failed;
  }

  async function refreshStatus(active: ActiveStaffSession) {
    const res = await callBarbetheusApi<MfaStatus>({
      path: '/iam/mfa',
      method: 'GET',
      session: active,
      locale,
    });
    if (res.ok && res.data) setStatus(res.data);
  }

  async function handleReauth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session || password.length < 1) return;
    setBusy(true);
    setMessage(null);
    const res = await callBarbetheusApi({
      path: '/iam/reauth',
      method: 'POST',
      session,
      locale,
      body: { password },
    });
    setBusy(false);
    setPassword('');
    setMessage(
      res.ok ? { tone: 'ok', text: t.reauthOk } : { tone: 'error', text: describeFailure(res) },
    );
  }

  async function handleBegin() {
    if (!session) return;
    setBusy(true);
    setMessage(null);
    const res = await callBarbetheusApi<{ secret: string; otpauthUri: string }>({
      path: '/iam/mfa',
      method: 'POST',
      session,
      locale,
      body: { action: 'begin' },
    });
    setBusy(false);
    if (res.ok && res.data) {
      setEnrollment(res.data);
    } else {
      setMessage({ tone: 'error', text: describeFailure(res) });
    }
  }

  async function handleConfirm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session) return;
    if (!/^\d{6}$/.test(code.trim())) {
      setMessage({ tone: 'error', text: t.invalidCode });
      return;
    }
    setBusy(true);
    setMessage(null);
    const res = await callBarbetheusApi({
      path: '/iam/mfa',
      method: 'POST',
      session,
      locale,
      body: { action: 'confirm', code: code.trim() },
    });
    setBusy(false);
    setCode('');
    if (res.ok) {
      setEnrollment(null);
      setMessage({ tone: 'ok', text: t.enrollOk });
      await refreshStatus(session);
    } else {
      setMessage({ tone: 'error', text: describeFailure(res) });
    }
  }

  const dashboard = session?.roleCode === 'volantius_support' ? '/superadmin' : '/admin';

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
        ) : (
          <div className="bt-auth-card bt-stack">
            <section aria-labelledby="sec-status">
              <h2 id="sec-status" className="bt-section-title">
                {t.statusTitle}
              </h2>
              {status ? (
                <div className="bt-row" style={{ gap: '8px' }}>
                  <Badge tone={status.enrolled ? 'success' : 'warning'}>
                    {status.enrolled ? t.enrolled : t.notEnrolled}
                  </Badge>
                  <Badge tone={status.sessionMfaVerified ? 'success' : 'warning'}>
                    {status.sessionMfaVerified ? t.sessionMfaOk : t.sessionMfaNo}
                  </Badge>
                </div>
              ) : null}
            </section>

            <form onSubmit={handleReauth} noValidate aria-labelledby="sec-reauth">
              <h2 id="sec-reauth" className="bt-section-title">
                {t.reauthTitle}
              </h2>
              <p className="bt-tagline">{t.reauthHelp}</p>
              <div className="bt-field">
                <label htmlFor="sec-password" className="bt-label">
                  {t.password}
                </label>
                <input
                  id="sec-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="bt-input"
                />
              </div>
              <button type="submit" className="bt-btn" disabled={busy || !session}>
                {t.reauthBtn}
              </button>
            </form>

            {!status?.enrolled ? (
              <section aria-labelledby="sec-enroll">
                <h2 id="sec-enroll" className="bt-section-title">
                  {t.enrollTitle}
                </h2>
                {enrollment ? (
                  <form onSubmit={handleConfirm} noValidate>
                    <p className="bt-label">{t.secretLabel}</p>
                    <p>
                      <code data-testid="totp-secret">{enrollment.secret}</code>
                    </p>
                    <p className="bt-label">{t.uriLabel}</p>
                    <p style={{ wordBreak: 'break-all' }}>
                      <code>{enrollment.otpauthUri}</code>
                    </p>
                    <p className="bt-tagline">{t.secretWarn}</p>
                    <div className="bt-field">
                      <label htmlFor="sec-code" className="bt-label">
                        {t.codeLabel}
                      </label>
                      <input
                        id="sec-code"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        value={code}
                        onChange={(e) => setCode(e.target.value)}
                        className="bt-input"
                      />
                    </div>
                    <button type="submit" className="bt-btn bt-btn-primary" disabled={busy}>
                      {t.confirmBtn}
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="bt-btn bt-btn-primary"
                    onClick={handleBegin}
                    disabled={busy || !session}
                  >
                    {t.beginBtn}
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
                  {message.text}
                </p>
              ) : null}
            </div>

            {session?.roleCode !== 'volantius_support' && (
              <Link href="/billing" className="bt-link">
                {t.billing}
              </Link>
            )}
            <Link href={dashboard} className="bt-link">
              {t.backWorkspace}
            </Link>
          </div>
        )}
      </main>
    </div>
  );
}
