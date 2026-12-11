'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Badge } from '@/ui/components/Badge';
import { saveActiveSession } from './session-store';

interface VerifiedActorSummary {
  readonly tenantId: string;
  readonly userId: string;
  readonly roleCode: string;
  readonly displayName?: string;
  readonly redirectPath?: '/admin' | '/reception' | '/barber';
  readonly mfaVerified: boolean;
}

const COPY = {
  es: {
    title: 'Iniciar sesión en BARBETHEUS',
    subtitle:
      'Acceso por rol: Dueño, Recepcionista o Barbero. Te llevamos directo a tu estación de trabajo.',
    langToggle: 'EN',
    modeEmail: 'Correo y contraseña',
    modeToken: 'Token + MFA',
    emailLabel: 'Correo electrónico',
    emailPlaceholder: 'nombre@tubarberia.com',
    passwordLabel: 'Contraseña',
    passwordPlaceholder: '••••••••',
    loginBtn: 'Entrar a mi estación',
    stepCredentials: '1. Credenciales de sesión',
    stepMfa: '2. Verificación MFA (6 dígitos)',
    tokenLabel: 'Token de sesión emitido (solo en memoria)',
    tokenPlaceholder: 'Pega tu token opaco de sesión',
    mfaLabel: 'Código TOTP de 6 dígitos',
    mfaPlaceholder: '123456',
    continueBtn: 'Continuar a MFA',
    verifyBtn: 'Verificar y entrar',
    verifying: 'Verificando acceso…',
    backBtn: 'Volver',
    tokenRequired: 'Ingresa un token de sesión válido.',
    emailInvalid: 'Ingresa tu correo y una contraseña de al menos 6 caracteres.',
    mfaInvalid: 'Ingresa un código numérico de 6 dígitos.',
    authError: 'Credenciales incorrectas o cuenta inactiva.',
    successTitle: 'Sesión verificada',
    roleLabel: 'Rol',
    mfaBadgeOk: 'Acceso verificado',
    mfaBadgePending: 'MFA requerido',
    openAdmin: 'Abrir mi estación',
    newShopPrompt: '¿Nueva barbería?',
    openOnboarding: 'Crear cuenta en 2 minutos',
  },
  en: {
    title: 'Sign in to BARBETHEUS',
    subtitle:
      'Role-based access for Owners, Receptionists, and Barbers. Routes straight to your workspace.',
    langToggle: 'ES',
    modeEmail: 'Email & password',
    modeToken: 'Token + MFA',
    emailLabel: 'Email address',
    emailPlaceholder: 'name@yourbarbershop.com',
    passwordLabel: 'Password',
    passwordPlaceholder: '••••••••',
    loginBtn: 'Sign in to my workspace',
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
    emailInvalid: 'Enter your email and a password of at least 6 characters.',
    mfaInvalid: 'Enter a 6-digit numeric verification code.',
    authError: 'Invalid credentials or inactive account.',
    successTitle: 'Session verified',
    roleLabel: 'Role',
    mfaBadgeOk: 'Access verified',
    mfaBadgePending: 'MFA required',
    openAdmin: 'Open my workspace',
    newShopPrompt: 'New barbershop?',
    openOnboarding: 'Create workspace in 2 minutes',
  },
} as const;

export function LoginFlow({ initialLocale = 'es' }: { readonly initialLocale?: 'es' | 'en' }) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const [authMode, setAuthMode] = useState<'email' | 'token'>('email');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [step, setStep] = useState<'token' | 'mfa' | 'verified'>('token');
  const [token, setToken] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [actor, setActor] = useState<VerifiedActorSummary | null>(null);

  const t = COPY[locale];

  async function handleEmailLogin(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!email.trim().includes('@') || password.length < 6) {
      setErrorMessage(t.emailInvalid);
      return;
    }
    setErrorMessage(null);
    setSubmitting(true);
    try {
      const response = await fetch('/api/v1/iam/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept-Language': locale,
        },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      if (!response.ok) {
        setErrorMessage(t.authError);
        return;
      }
      const payload = (await response.json()) as {
        data?: {
          readonly sessionToken: string;
          readonly tenantId: string;
          readonly branchId?: string | null;
          readonly branchName?: string | null;
          readonly businessName: string;
          readonly slug: string;
          readonly userId: string;
          readonly displayName: string;
          readonly roleCode: 'owner' | 'manager' | 'receptionist' | 'barber';
          readonly redirectPath: '/admin' | '/reception' | '/barber';
        };
      };
      if (!payload.data) {
        setErrorMessage(t.authError);
        return;
      }
      saveActiveSession({
        tenantId: payload.data.tenantId,
        bearerToken: payload.data.sessionToken,
        ...(payload.data.branchId ? { branchId: payload.data.branchId } : {}),
        ...(payload.data.branchName ? { branchName: payload.data.branchName } : {}),
        businessName: payload.data.businessName,
        slug: payload.data.slug,
        displayName: payload.data.displayName,
        roleCode: payload.data.roleCode,
      });
      setActor({
        tenantId: payload.data.tenantId,
        userId: payload.data.userId,
        roleCode: payload.data.roleCode,
        displayName: payload.data.displayName,
        redirectPath: payload.data.redirectPath,
        mfaVerified: true,
      });
      setStep('verified');
      if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'test') {
        window.location.assign(payload.data.redirectPath);
      }
    } catch {
      setErrorMessage(t.authError);
    } finally {
      setSubmitting(false);
    }
  }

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

  const targetWorkspace = actor?.redirectPath ?? '/admin';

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
        {step === 'verified' && actor ? (
          <section className="bt-auth-card" aria-live="polite">
            <div className="bt-row" style={{ justifyContent: 'space-between' }}>
              <h2 className="bt-section-title" style={{ margin: 0 }}>
                {t.successTitle}
              </h2>
              <Badge tone={actor.mfaVerified ? 'success' : 'warning'}>
                {actor.mfaVerified ? t.mfaBadgeOk : t.mfaBadgePending}
              </Badge>
            </div>
            <p className="bt-tagline" style={{ marginTop: '0.75rem' }}>
              {actor.displayName ? <strong>{actor.displayName} · </strong> : null}
              {t.roleLabel}: <strong>{actor.roleCode}</strong>
            </p>
            <div className="bt-row" style={{ marginTop: '1.25rem' }}>
              <Link href={targetWorkspace} className="bt-btn bt-btn-primary">
                {t.openAdmin} ({targetWorkspace})
              </Link>
            </div>
          </section>
        ) : (
          <div className="bt-auth-card bt-stack">
            <div className="bt-row" style={{ gap: '8px' }}>
              <button
                type="button"
                className={authMode === 'email' ? 'bt-btn bt-btn-primary' : 'bt-btn'}
                onClick={() => {
                  setAuthMode('email');
                  setErrorMessage(null);
                }}
              >
                {t.modeEmail}
              </button>
              <button
                type="button"
                className={authMode === 'token' ? 'bt-btn bt-btn-primary' : 'bt-btn'}
                onClick={() => {
                  setAuthMode('token');
                  setStep('token');
                  setErrorMessage(null);
                }}
              >
                {t.modeToken}
              </button>
            </div>

            {authMode === 'email' ? (
              <form onSubmit={handleEmailLogin} noValidate>
                <div className="bt-field">
                  <label htmlFor="bt-login-email" className="bt-label">
                    {t.emailLabel}
                  </label>
                  <input
                    id="bt-login-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={t.emailPlaceholder}
                    className="bt-input"
                    required
                  />
                </div>
                <div className="bt-field">
                  <label htmlFor="bt-login-password" className="bt-label">
                    {t.passwordLabel}
                  </label>
                  <input
                    id="bt-login-password"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t.passwordPlaceholder}
                    className="bt-input"
                    required
                  />
                </div>
                {errorMessage ? (
                  <p role="alert" className="bt-alert">
                    {errorMessage}
                  </p>
                ) : null}
                <button
                  type="submit"
                  className="bt-btn bt-btn-primary"
                  style={{ width: '100%', marginTop: '12px' }}
                  disabled={submitting}
                >
                  {submitting ? t.verifying : t.loginBtn}
                </button>
              </form>
            ) : step === 'token' ? (
              <form onSubmit={handleContinueToMfa} noValidate>
                <h2 className="bt-section-title">{t.stepCredentials}</h2>
                <div className="bt-field">
                  <label htmlFor="bt-session-token" className="bt-label">
                    {t.tokenLabel}
                  </label>
                  <input
                    id="bt-session-token"
                    type="password"
                    autoComplete="off"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder={t.tokenPlaceholder}
                    className="bt-input"
                    required
                  />
                </div>
                {errorMessage ? (
                  <p role="alert" className="bt-alert">
                    {errorMessage}
                  </p>
                ) : null}
                <button type="submit" className="bt-btn bt-btn-primary" style={{ width: '100%' }}>
                  {t.continueBtn}
                </button>
              </form>
            ) : (
              <form onSubmit={handleVerifyMfa} noValidate>
                <h2 className="bt-section-title">{t.stepMfa}</h2>
                <div className="bt-field">
                  <label htmlFor="bt-mfa-code" className="bt-label">
                    {t.mfaLabel}
                  </label>
                  <input
                    id="bt-mfa-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                    placeholder={t.mfaPlaceholder}
                    className="bt-input"
                    required
                  />
                </div>
                {errorMessage ? (
                  <p role="alert" className="bt-alert">
                    {errorMessage}
                  </p>
                ) : null}
                <div className="bt-row" style={{ justifyContent: 'space-between' }}>
                  <button
                    type="button"
                    className="bt-btn bt-btn-ghost"
                    onClick={() => setStep('token')}
                  >
                    {t.backBtn}
                  </button>
                  <button type="submit" className="bt-btn bt-btn-primary" disabled={submitting}>
                    {submitting ? t.verifying : t.verifyBtn}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        <p className="bt-tagline" style={{ textAlign: 'center', marginTop: '1.25rem' }}>
          {t.newShopPrompt}{' '}
          <Link href="/onboarding" className="bt-link">
            {t.openOnboarding}
          </Link>
        </p>
      </main>
    </div>
  );
}
