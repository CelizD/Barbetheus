'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

type Locale = 'es' | 'en';

const MIN_LENGTH = 10;

const COPY = {
  es: {
    requestTitle: 'Restablecer contraseña',
    requestHelp:
      'Escribe el correo de tu cuenta. Si existe, te enviaremos un enlace válido por 30 minutos.',
    emailLabel: 'Correo electrónico',
    send: 'Enviar enlace',
    sending: 'Enviando…',
    sentTitle: 'Revisa tu correo',
    sentBody:
      'Si hay una cuenta con ese correo, recibirás un enlace para elegir una nueva contraseña. Revisa también la carpeta de spam.',
    invalidEmail: 'Ingresa un correo válido.',
    tooMany: 'Demasiados intentos. Espera un rato e inténtalo de nuevo.',
    confirmTitle: 'Elige una nueva contraseña',
    passwordLabel: 'Nueva contraseña',
    confirmLabel: 'Repite la contraseña',
    save: 'Guardar contraseña',
    saving: 'Guardando…',
    tooShort: `Usa al menos ${MIN_LENGTH} caracteres.`,
    mismatch: 'Las contraseñas no coinciden.',
    missingToken: 'El enlace no es válido. Solicita uno nuevo.',
    badToken: 'El enlace venció, ya se usó o no es válido. Solicita uno nuevo.',
    generic: 'No se pudo completar la solicitud. Inténtalo de nuevo.',
    doneTitle: 'Contraseña actualizada',
    doneBody:
      'Cerramos todas tus sesiones abiertas. Inicia sesión con tu nueva contraseña; tu verificación en dos pasos sigue activa.',
    goLogin: 'Ir a iniciar sesión',
    backLogin: 'Volver a iniciar sesión',
    langToggle: 'EN',
  },
  en: {
    requestTitle: 'Reset your password',
    requestHelp:
      'Enter your account email. If it exists, we will send a link valid for 30 minutes.',
    emailLabel: 'Email address',
    send: 'Send link',
    sending: 'Sending…',
    sentTitle: 'Check your email',
    sentBody:
      'If an account exists for that email, you will receive a link to choose a new password. Check your spam folder too.',
    invalidEmail: 'Enter a valid email.',
    tooMany: 'Too many attempts. Please wait a while and try again.',
    confirmTitle: 'Choose a new password',
    passwordLabel: 'New password',
    confirmLabel: 'Repeat the password',
    save: 'Save password',
    saving: 'Saving…',
    tooShort: `Use at least ${MIN_LENGTH} characters.`,
    mismatch: 'Passwords do not match.',
    missingToken: 'This link is not valid. Request a new one.',
    badToken: 'The link expired, was already used, or is not valid. Request a new one.',
    generic: 'The request could not be completed. Please try again.',
    doneTitle: 'Password updated',
    doneBody:
      'We signed out all your open sessions. Sign in with your new password; your two-step verification stays active.',
    goLogin: 'Go to sign in',
    backLogin: 'Back to sign in',
    langToggle: 'ES',
  },
} as const;

export interface PasswordResetFlowProps {
  readonly mode: 'request' | 'confirm';
  readonly initialLocale?: Locale;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Self-service password reset (SEC-004). The reset token arrives in the URL *fragment*, so it is
 * never sent to the server in a request line, logs, or the Referer header.
 */
export function PasswordResetFlow({
  mode,
  initialLocale = 'es',
  fetchImpl,
}: PasswordResetFlowProps) {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const t = COPY[locale];
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (mode !== 'confirm') return;
    const match = window.location.hash.match(/token=([A-Za-z0-9_-]+)/);
    setToken(match?.[1] ?? '');
    // Remove the secret from the address bar/history as soon as it is read.
    if (match) window.history.replaceState(null, '', window.location.pathname);
  }, [mode]);

  async function submitRequest(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!email.trim().includes('@')) {
      setError(t.invalidEmail);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await (fetchImpl ?? fetch)('/api/v1/iam/password-reset/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept-Language': locale },
        body: JSON.stringify({ email: email.trim() }),
      });
      if (res.ok) setDone(true);
      else setError(res.status === 429 ? t.tooMany : t.generic);
    } catch {
      setError(t.generic);
    } finally {
      setBusy(false);
    }
  }

  async function submitConfirm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password.length < MIN_LENGTH) {
      setError(t.tooShort);
      return;
    }
    if (password !== repeat) {
      setError(t.mismatch);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await (fetchImpl ?? fetch)('/api/v1/iam/password-reset/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept-Language': locale },
        body: JSON.stringify({ token, newPassword: password }),
      });
      if (res.ok) {
        setPassword('');
        setRepeat('');
        setDone(true);
      } else {
        setError(res.status === 400 ? t.badToken : res.status === 429 ? t.tooMany : t.generic);
      }
    } catch {
      setError(t.generic);
    } finally {
      setBusy(false);
    }
  }

  const title = mode === 'request' ? t.requestTitle : t.confirmTitle;

  return (
    <div className="bt-shell">
      <header className="bt-header">
        <h1 className="bt-brand">{title}</h1>
        <button
          type="button"
          className="bt-btn bt-btn-ghost"
          onClick={() => setLocale(locale === 'es' ? 'en' : 'es')}
        >
          {t.langToggle}
        </button>
      </header>
      <main id="main-content" className="bt-auth-container">
        <div className="bt-auth-card bt-stack">
          {done ? (
            <section role="status" aria-live="polite">
              <h2 className="bt-section-title">{mode === 'request' ? t.sentTitle : t.doneTitle}</h2>
              <p className="bt-tagline">{mode === 'request' ? t.sentBody : t.doneBody}</p>
              <Link href="/login" className="bt-btn bt-btn-primary">
                {mode === 'request' ? t.backLogin : t.goLogin}
              </Link>
            </section>
          ) : mode === 'request' ? (
            <form onSubmit={(e) => void submitRequest(e)} noValidate>
              <p className="bt-tagline">{t.requestHelp}</p>
              <div className="bt-field">
                <label htmlFor="bt-reset-email" className="bt-label">
                  {t.emailLabel}
                </label>
                <input
                  id="bt-reset-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="bt-input"
                  required
                />
              </div>
              {error ? (
                <p role="alert" className="bt-alert">
                  {error}
                </p>
              ) : null}
              <button type="submit" className="bt-btn bt-btn-primary" disabled={busy}>
                {busy ? t.sending : t.send}
              </button>
              <p style={{ textAlign: 'center', marginTop: '0.75rem' }}>
                <Link href="/login" className="bt-link">
                  {t.backLogin}
                </Link>
              </p>
            </form>
          ) : token === '' ? (
            <section>
              <p role="alert" className="bt-alert">
                {t.missingToken}
              </p>
              <Link href="/forgot-password" className="bt-btn bt-btn-primary">
                {t.requestTitle}
              </Link>
            </section>
          ) : (
            <form onSubmit={(e) => void submitConfirm(e)} noValidate>
              <div className="bt-field">
                <label htmlFor="bt-reset-password" className="bt-label">
                  {t.passwordLabel}
                </label>
                <input
                  id="bt-reset-password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="bt-input"
                  required
                />
              </div>
              <div className="bt-field">
                <label htmlFor="bt-reset-repeat" className="bt-label">
                  {t.confirmLabel}
                </label>
                <input
                  id="bt-reset-repeat"
                  type="password"
                  autoComplete="new-password"
                  value={repeat}
                  onChange={(e) => setRepeat(e.target.value)}
                  className="bt-input"
                  required
                />
              </div>
              {error ? (
                <p role="alert" className="bt-alert">
                  {error}
                </p>
              ) : null}
              <button
                type="submit"
                className="bt-btn bt-btn-primary"
                disabled={busy || token === null}
              >
                {busy ? t.saving : t.save}
              </button>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
