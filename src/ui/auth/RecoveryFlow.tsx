'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

const COPY = {
  es: {
    title: 'Recuperar acceso',
    subtitle: 'Te enviaremos un enlace de un solo uso, válido 30 minutos.',
    langToggle: 'EN',
    email: 'Correo electrónico',
    requestBtn: 'Enviar enlace',
    accepted:
      'Si el correo está registrado, recibirás un enlace en unos minutos. Revisa también el spam.',
    newPassword: 'Nueva contraseña (mínimo 10 caracteres)',
    confirmBtn: 'Cambiar contraseña',
    done: 'Contraseña actualizada. Tus sesiones anteriores se cerraron; inicia sesión de nuevo.',
    goLogin: 'Ir a iniciar sesión',
    invalid: 'El enlace es inválido o venció. Solicita uno nuevo.',
    weak: 'La contraseña no cumple la política (mínimo 10 caracteres, no repetitiva ni común).',
    rateLimited: 'Demasiados intentos. Espera una hora e inténtalo de nuevo.',
    failed: 'No se pudo completar la operación.',
    emailInvalid: 'Ingresa un correo válido.',
  },
  en: {
    title: 'Recover access',
    subtitle: 'We will email you a single-use link, valid for 30 minutes.',
    langToggle: 'ES',
    email: 'Email address',
    requestBtn: 'Send link',
    accepted: 'If the email is registered you will receive a link shortly. Check spam too.',
    newPassword: 'New password (at least 10 characters)',
    confirmBtn: 'Change password',
    done: 'Password updated. Your previous sessions were signed out; sign in again.',
    goLogin: 'Go to sign in',
    invalid: 'The link is invalid or expired. Request a new one.',
    weak: 'Password does not meet the policy (min 10 characters, not repetitive or common).',
    rateLimited: 'Too many attempts. Wait an hour and try again.',
    failed: 'The operation could not be completed.',
    emailInvalid: 'Enter a valid email.',
  },
} as const;

export function RecoveryFlow({ initialLocale = 'es' }: { readonly initialLocale?: 'es' | 'en' }) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const [email, setEmail] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [phase, setPhase] = useState<'form' | 'accepted' | 'done'>('form');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const t = COPY[locale];

  useEffect(() => {
    // The token travels in the URL fragment so it never reaches server logs or Referer headers.
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const fromHash = hash.get('token');
    if (fromHash) setToken(fromHash);
    const fromQuery = hash.get('email') ?? new URLSearchParams(window.location.search).get('email');
    if (fromQuery) setEmail(fromQuery);
    if (fromHash) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  async function post(body: Record<string, unknown>) {
    return fetch('/api/v1/iam/recovery', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept-Language': locale },
      body: JSON.stringify(body),
    });
  }

  function explain(status: number): string {
    if (status === 429) return t.rateLimited;
    if (status === 400) return t.weak;
    if (status === 401) return t.invalid;
    return t.failed;
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!email.includes('@')) {
      setError(t.emailInvalid);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = token
        ? await post({ action: 'confirm_reset', email: email.trim(), token, newPassword })
        : await post({ action: 'request_reset', email: email.trim() });
      if (res.ok) {
        setNewPassword('');
        setPhase(token ? 'done' : 'accepted');
      } else {
        setError(explain(res.status));
      }
    } catch {
      setError(t.failed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bt-shell">
      <header className="bt-header">
        <div>
          <h1 className="bt-brand">{t.title}</h1>
          <p className="bt-tagline">{t.subtitle}</p>
        </div>
        <button
          type="button"
          className="bt-btn bt-btn-ghost"
          onClick={() => setLocale(locale === 'es' ? 'en' : 'es')}
        >
          {t.langToggle}
        </button>
      </header>
      <main id="main-content" className="bt-auth-container">
        <div className="bt-auth-card bt-stack" aria-live="polite">
          {phase === 'form' ? (
            <form onSubmit={handleSubmit} noValidate>
              <div className="bt-field">
                <label htmlFor="rec-email" className="bt-label">
                  {t.email}
                </label>
                <input
                  id="rec-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="bt-input"
                  required
                />
              </div>
              {token ? (
                <div className="bt-field">
                  <label htmlFor="rec-password" className="bt-label">
                    {t.newPassword}
                  </label>
                  <input
                    id="rec-password"
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="bt-input"
                    required
                  />
                </div>
              ) : null}
              {error ? (
                <p role="alert" className="bt-alert">
                  {error}
                </p>
              ) : null}
              <button
                type="submit"
                className="bt-btn bt-btn-primary"
                style={{ width: '100%', marginTop: '12px' }}
                disabled={busy}
              >
                {token ? t.confirmBtn : t.requestBtn}
              </button>
            </form>
          ) : (
            <p role="status">{phase === 'accepted' ? t.accepted : t.done}</p>
          )}
          <Link href="/login" className="bt-link">
            {t.goLogin}
          </Link>
        </div>
      </main>
    </div>
  );
}
