'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Badge } from '@/ui/components/Badge';

interface VerifiedActorSummary {
  readonly userId: string;
  readonly tenantId: string;
  readonly roleCode: string;
  readonly mfaVerified: boolean;
}

const COPY = {
  es: {
    title: 'Iniciar sesión en BARBETHEUS',
    subtitle: 'Acceso seguro multiempresa con verificación MFA para personal autorizado.',
    langToggle: 'EN',
    stepCredentials: '1. Credenciales de sesión',
    stepMfa: '2. Verificación MFA (6 dígitos)',
    tokenLabel: 'Token de sesión emitido (solo en memoria)',
    tokenPlaceholder: 'Pega tu token opaco de sesión',
    mfaLabel: 'Código TOTP de 6 dígitos',
    mfaPlaceholder: '123456',
    continueBtn: 'Continuar a MFA',
    verifyBtn: 'Verificar y entrar',
    verifying: 'Verificando sesión…',
    backBtn: 'Volver',
    tokenRequired: 'Ingresa un token de sesión válido.',
    mfaInvalid: 'Ingresa un código numérico de exactamente 6 dígitos.',
    authError: 'No se pudo verificar la sesión. Revisa tus credenciales.',
    successTitle: 'Sesión verificada',
    roleLabel: 'Rol',
    mfaBadgeOk: 'MFA verificado',
    mfaBadgePending: 'MFA requerido',
    openAdmin: 'Abrir Consola Operativa',
    newShopPrompt: '¿Nueva barbería?',
    openOnboarding: 'Crear cuenta en 2 minutos',
  },
  en: {
    title: 'Sign in to BARBETHEUS',
    subtitle: 'Secure multi-tenant sign-in with MFA verification for authorized staff.',
    langToggle: 'ES',
    stepCredentials: '1. Session credentials',
    stepMfa: '2. MFA verification (6 digits)',
    tokenLabel: 'Issued session token (in-memory only)',
    tokenPlaceholder: 'Paste your opaque session token',
    mfaLabel: '6-digit TOTP code',
    mfaPlaceholder: '123456',
    continueBtn: 'Continue to MFA',
    verifyBtn: 'Verify and enter',
    verifying: 'Verifying session…',
    backBtn: 'Back',
    tokenRequired: 'Enter a valid session token.',
    mfaInvalid: 'Enter a 6-digit numeric verification code.',
    authError: 'Unable to verify session. Check your credentials.',
    successTitle: 'Session verified',
    roleLabel: 'Role',
    mfaBadgeOk: 'MFA verified',
    mfaBadgePending: 'MFA required',
    openAdmin: 'Open Operations Console',
    newShopPrompt: 'New barbershop?',
    openOnboarding: 'Create workspace in 2 minutes',
  },
} as const;

export function LoginFlow({ initialLocale = 'es' }: { readonly initialLocale?: 'es' | 'en' }) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const [step, setStep] = useState<'token' | 'mfa' | 'verified'>('token');
  const [token, setToken] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [actor, setActor] = useState<VerifiedActorSummary | null>(null);

  const t = COPY[locale];

  function handleContinueToMfa(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (token.trim().length < 8) {
      setErrorMessage(t.tokenRequired);
      return;
    }
    setErrorMessage(null);
    setStep('mfa');
  }

  async function handleVerifyMfa(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^\d{6}$/.test(mfaCode.trim())) {
      setErrorMessage(t.mfaInvalid);
      return;
    }
    setErrorMessage(null);
    setSubmitting(true);
    try {
      const response = await fetch('/api/v1/iam/me', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token.trim()}`,
          'Accept-Language': locale,
          'X-MFA-Code': mfaCode.trim(),
        },
        cache: 'no-store',
      });
      if (!response.ok) {
        setErrorMessage(t.authError);
        return;
      }
      const payload = (await response.json()) as { data?: VerifiedActorSummary };
      if (!payload.data) {
        setErrorMessage(t.authError);
        return;
      }
      const { saveActiveSession } = await import('./session-store');
      saveActiveSession({
        tenantId: payload.data.tenantId,
        bearerToken: token.trim(),
      });
      setActor(payload.data);
      setStep('verified');
    } catch {
      setErrorMessage(t.authError);
    } finally {
      setSubmitting(false);
    }
  }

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
          <Link href="/onboarding" className="bt-btn bt-btn-ghost">
            {t.openOnboarding}
          </Link>
        </div>
      </header>

      <main id="main-content" className="bt-auth-container">
        {errorMessage ? (
          <div role="alert" className="bt-alert">
            {errorMessage}
          </div>
        ) : null}

        {step === 'token' ? (
          <form
            onSubmit={handleContinueToMfa}
            className="bt-auth-card"
            aria-label={t.stepCredentials}
          >
            <h2 className="bt-section-title">{t.stepCredentials}</h2>
            <p className="bt-section-desc">{t.subtitle}</p>
            <div className="bt-field">
              <label htmlFor="login-session-token" className="bt-label">
                {t.tokenLabel}
              </label>
              <input
                id="login-session-token"
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder={t.tokenPlaceholder}
                className="bt-input"
              />
            </div>
            <button type="submit" className="bt-btn bt-btn-primary" style={{ width: '100%' }}>
              {t.continueBtn}
            </button>
          </form>
        ) : null}

        {step === 'mfa' ? (
          <form onSubmit={handleVerifyMfa} className="bt-auth-card" aria-label={t.stepMfa}>
            <h2 className="bt-section-title">{t.stepMfa}</h2>
            <div className="bt-field">
              <label htmlFor="login-mfa-code" className="bt-label">
                {t.mfaLabel}
              </label>
              <input
                id="login-mfa-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value)}
                placeholder={t.mfaPlaceholder}
                className="bt-input"
              />
            </div>
            <div className="bt-row" style={{ justifyContent: 'space-between' }}>
              <button
                type="button"
                className="bt-btn bt-btn-ghost"
                onClick={() => {
                  setErrorMessage(null);
                  setStep('token');
                }}
              >
                {t.backBtn}
              </button>
              <button type="submit" className="bt-btn bt-btn-primary" disabled={submitting}>
                {submitting ? t.verifying : t.verifyBtn}
              </button>
            </div>
          </form>
        ) : null}

        {step === 'verified' && actor ? (
          <section className="bt-auth-card" aria-live="polite">
            <div className="bt-row" style={{ justifyContent: 'space-between' }}>
              <h2 className="bt-section-title">{t.successTitle}</h2>
              <Badge tone={actor.mfaVerified ? 'success' : 'warning'}>
                {actor.mfaVerified ? t.mfaBadgeOk : t.mfaBadgePending}
              </Badge>
            </div>
            <p className="bt-tagline">
              {t.roleLabel}: <strong>{actor.roleCode}</strong>
            </p>
            <div className="bt-row" style={{ marginTop: '1.25rem' }}>
              <Link href="/admin" className="bt-btn bt-btn-primary">
                {t.openAdmin}
              </Link>
            </div>
          </section>
        ) : null}

        <p className="bt-tagline" style={{ marginTop: '1.25rem', textAlign: 'center' }}>
          {t.newShopPrompt}{' '}
          <Link href="/onboarding" className="bt-link">
            {t.openOnboarding}
          </Link>
        </p>
      </main>
    </div>
  );
}
