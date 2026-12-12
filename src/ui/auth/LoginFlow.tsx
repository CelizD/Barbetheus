'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Badge } from '@/ui/components/Badge';
import { MfaStep } from './MfaStep';
import { saveActiveSession, type ActiveStaffSession } from './session-store';

type MfaState = 'verified' | 'challenge' | 'enrollment_required' | 'not_required';

interface PendingLogin {
  readonly session: ActiveStaffSession;
  readonly actor: VerifiedActorSummary;
  readonly mfaState: 'challenge' | 'enrollment_required';
}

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
    emailLabel: 'Correo electrónico',
    emailPlaceholder: 'nombre@tubarberia.com',
    passwordLabel: 'Contraseña',
    passwordPlaceholder: '••••••••',
    loginBtn: 'Entrar a mi estación',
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
    forgot: '¿Olvidaste tu contraseña?',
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
    forgot: 'Forgot your password?',
  },
} as const;

export function LoginFlow({ initialLocale = 'es' }: { readonly initialLocale?: 'es' | 'en' }) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [step, setStep] = useState<'credentials' | 'mfa' | 'verified'>('credentials');
  const [pending, setPending] = useState<PendingLogin | null>(null);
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
    setErrorMessage(null);
    setSubmitting(true);
    try {
      const response = await fetch('/api/v1/iam/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept-Language': locale,
          'X-Session-Delivery': 'cookie',
        },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      if (!response.ok) {
        setErrorMessage(t.authError);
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
          readonly roleCode: 'owner' | 'manager' | 'receptionist' | 'barber';
          readonly redirectPath: '/admin' | '/reception' | '/barber';
          readonly mfaState?: MfaState;
        };
      };
      if (!payload.data) {
        setErrorMessage(t.authError);
        return;
      }
      const session: ActiveStaffSession = {
        tenantId: payload.data.tenantId,
        ...(payload.data.branchId ? { branchId: payload.data.branchId } : {}),
        ...(payload.data.branchName ? { branchName: payload.data.branchName } : {}),
        businessName: payload.data.businessName,
        slug: payload.data.slug,
        displayName: payload.data.displayName,
        roleCode: payload.data.roleCode,
      };
      const mfaState = payload.data.mfaState ?? 'not_required';
      const summary: VerifiedActorSummary = {
        tenantId: payload.data.tenantId,
        userId: payload.data.userId,
        roleCode: payload.data.roleCode,
        displayName: payload.data.displayName,
        redirectPath: payload.data.redirectPath,
        mfaVerified: mfaState === 'verified',
      };
      if (mfaState === 'challenge' || mfaState === 'enrollment_required') {
        // The session is NOT stored until the second factor is verified (SEC-005).
        setPending({ session, actor: summary, mfaState });
        setStep('mfa');
        return;
      }
      completeLogin(session, summary);
    } catch {
      setErrorMessage(t.authError);
    } finally {
      setSubmitting(false);
    }
  }

  function completeLogin(session: ActiveStaffSession, summary: VerifiedActorSummary) {
    saveActiveSession(session);
    setActor(summary);
    setPending(null);
    setStep('verified');
    if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'test') {
      window.location.assign(summary.redirectPath ?? '/admin');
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
            {step === 'credentials' ? (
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
                <p style={{ textAlign: 'center', marginTop: '0.75rem' }}>
                  <Link href="/forgot-password" className="bt-link">
                    {t.forgot}
                  </Link>
                </p>
              </form>
            ) : pending ? (
              <MfaStep
                locale={locale}
                session={{
                  tenantId: pending.session.tenantId,
                  ...(pending.session.branchId ? { branchId: pending.session.branchId } : {}),
                }}
                mode={pending.mfaState === 'challenge' ? 'challenge' : 'enroll'}
                onVerified={() =>
                  completeLogin(pending.session, { ...pending.actor, mfaVerified: true })
                }
              />
            ) : null}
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
