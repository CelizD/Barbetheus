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
  readonly redirectPath: '/admin' | '/reception' | '/barber' | '/superadmin';
  /** Reported by the SERVER: true only when a second factor was actually proven. */
  readonly mfaVerified: boolean;
}

const COPY = {
  es: {
    title: 'Iniciar sesión en BARBETHEUS',
    subtitle:
      'Acceso por rol: Dueño, Recepcionista o Barbero. Te llevamos directo a tu estación de trabajo.',
    langToggle: 'EN',
    emailLabel: 'Correo electrónico',
    emailPlaceholder: 'nombre@tubarberia.com',
    passwordLabel: 'Contraseña',
    passwordPlaceholder: '••••••••',
    loginBtn: 'Entrar a mi estación',
    mfaLabel: 'Código TOTP de 6 dígitos',
    mfaPrompt: 'Tu cuenta tiene autenticador: ingresa el código de 6 dígitos.',
    mfaInvalid: 'Ingresa un código numérico de 6 dígitos.',
    rateLimited: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.',
    forgotPassword: '¿Olvidaste tu contraseña?',
    securityLink: 'Activar verificación en dos pasos',
    mfaPlaceholder: '123456',
    verifying: 'Verificando acceso…',
    emailInvalid: 'Ingresa tu correo y tu contraseña.',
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
    emailLabel: 'Email address',
    emailPlaceholder: 'name@yourbarbershop.com',
    passwordLabel: 'Password',
    passwordPlaceholder: '••••••••',
    loginBtn: 'Sign in to my workspace',
    mfaLabel: '6-digit TOTP code',
    mfaPrompt: 'Your account has an authenticator: enter the 6-digit code.',
    mfaInvalid: 'Enter a 6-digit numeric verification code.',
    rateLimited: 'Too many attempts. Wait a few minutes and try again.',
    forgotPassword: 'Forgot your password?',
    securityLink: 'Turn on two-step verification',
    mfaPlaceholder: '123456',
    verifying: 'Verifying session…',
    emailInvalid: 'Enter your email and your password.',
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

export function LoginFlow({
  initialLocale = 'es',
  mvp = false,
}: {
  readonly initialLocale?: 'es' | 'en';
  readonly mvp?: boolean;
}) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [needsTotp, setNeedsTotp] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [actor, setActor] = useState<VerifiedActorSummary | null>(null);

  const t = COPY[locale];

  async function handleEmailLogin(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!email.trim().includes('@') || password.length < 1) {
      setErrorMessage(t.emailInvalid);
      return;
    }
    if (needsTotp && !/^\d{6}$/.test(totpCode.trim())) {
      setErrorMessage(t.mfaInvalid);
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
        body: JSON.stringify({
          email: email.trim(),
          password,
          ...(needsTotp ? { totpCode: totpCode.trim() } : {}),
        }),
      });
      if (!response.ok) {
        const failure = (await response.json().catch(() => null)) as {
          error?: { code?: string };
        } | null;
        if (response.status === 403 && failure?.error?.code === 'MFA_REQUIRED') {
          setNeedsTotp(true);
          setErrorMessage(t.mfaPrompt);
        } else if (response.status === 429) {
          setErrorMessage(t.rateLimited);
        } else {
          setErrorMessage(t.authError);
        }
        return;
      }
      const payload = (await response.json()) as {
        data?: {
          readonly tenantId: string;
          readonly branchId?: string | null;
          readonly branchName?: string | null;
          readonly businessName: string;
          readonly slug: string;
          readonly userId: string;
          readonly displayName: string;
          readonly roleCode: 'owner' | 'manager' | 'receptionist' | 'barber' | 'volantius_support';
          readonly redirectPath: '/admin' | '/reception' | '/barber' | '/superadmin';
          readonly mfaVerified?: boolean;
        };
      };
      if (!payload.data) {
        setErrorMessage(t.authError);
        return;
      }
      saveActiveSession({
        tenantId: payload.data.tenantId,
        ...(payload.data.branchId ? { branchId: payload.data.branchId } : {}),
        ...(payload.data.branchName ? { branchName: payload.data.branchName } : {}),
        businessName: payload.data.businessName,
        slug: payload.data.slug,
        displayName: payload.data.displayName,
        roleCode: payload.data.roleCode,
      });
      const mfaVerified = payload.data.mfaVerified === true;
      setActor({
        tenantId: payload.data.tenantId,
        userId: payload.data.userId,
        roleCode: payload.data.roleCode,
        displayName: payload.data.displayName,
        redirectPath: payload.data.redirectPath,
        mfaVerified,
      });
      setPassword('');
      setTotpCode('');
      // Accounts still without a second factor are sent to enroll before anything sensitive.
      const needsEnrollment =
        !mfaVerified && ['owner', 'volantius_support'].includes(payload.data.roleCode);
      if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'test' && !needsEnrollment) {
        window.location.assign(payload.data.redirectPath);
      }
    } catch {
      setErrorMessage(t.authError);
    } finally {
      setSubmitting(false);
    }
  }

  const targetWorkspace = actor?.redirectPath ?? '/admin';

  return (
    <div className={mvp ? 'bt-shell bt-mvp' : 'bt-shell'}>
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
          {!mvp && (
            <Link href="/onboarding" className="bt-btn bt-btn-ghost">
              {t.openOnboarding}
            </Link>
          )}
        </div>
      </header>

      <main id="main-content" className="bt-auth-container">
        {actor ? (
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
              {!actor.mfaVerified ? (
                <Link href="/security" className="bt-btn">
                  {t.securityLink}
                </Link>
              ) : null}
            </div>
          </section>
        ) : (
          <div className="bt-auth-card bt-stack">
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
              {needsTotp ? (
                <div className="bt-field">
                  <label htmlFor="bt-login-totp" className="bt-label">
                    {t.mfaLabel}
                  </label>
                  <input
                    id="bt-login-totp"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder={t.mfaPlaceholder}
                    className="bt-input"
                    required
                  />
                </div>
              ) : null}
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
            <p className="bt-tagline" style={{ textAlign: 'center' }}>
              <Link href="/recover" className="bt-link">
                {t.forgotPassword}
              </Link>
            </p>
          </div>
        )}

        {!mvp && (
          <p className="bt-tagline" style={{ textAlign: 'center', marginTop: '1.25rem' }}>
            {t.newShopPrompt}{' '}
            <Link href="/onboarding" className="bt-link">
              {t.openOnboarding}
            </Link>
          </p>
        )}
      </main>
    </div>
  );
}
