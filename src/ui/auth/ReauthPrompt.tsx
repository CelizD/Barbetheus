'use client';

import { useState } from 'react';
import { callBarbetheusApi, type AdminSessionCredentials } from '@/ui/admin/api-client';

const COPY = {
  es: {
    title: 'Confirma tu contraseña',
    help: 'Esta acción sensible requiere volver a autenticarte (válido 15 minutos).',
    label: 'Contraseña',
    submit: 'Confirmar',
    busy: 'Confirmando…',
    wrong: 'Contraseña incorrecta.',
    locked: 'Demasiados intentos. Espera 15 minutos.',
    generic: 'No se pudo confirmar tu identidad.',
  },
  en: {
    title: 'Confirm your password',
    help: 'This sensitive action requires you to sign in again (valid for 15 minutes).',
    label: 'Password',
    submit: 'Confirm',
    busy: 'Confirming…',
    wrong: 'Wrong password.',
    locked: 'Too many attempts. Wait 15 minutes.',
    generic: 'Your identity could not be confirmed.',
  },
} as const;

/** SEC-004: password re-entry that refreshes `reauthenticated_at` for the current session. */
export function ReauthPrompt({
  locale,
  session,
  onDone,
}: {
  readonly locale: 'es' | 'en';
  readonly session: AdminSessionCredentials;
  readonly onDone: () => void;
}) {
  const t = COPY[locale];
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const res = await callBarbetheusApi({
      path: '/iam/reauth',
      method: 'POST',
      session,
      locale,
      body: { password },
    });
    setBusy(false);
    if (res.ok) {
      setPassword('');
      onDone();
      return;
    }
    setError(res.status === 429 ? t.locked : res.status === 401 ? t.wrong : t.generic);
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="bt-stack" aria-labelledby="bt-reauth-title">
      <h2 id="bt-reauth-title" className="bt-section-title">
        {t.title}
      </h2>
      <p className="bt-tagline">{t.help}</p>
      <div className="bt-field">
        <label htmlFor="bt-reauth-password" className="bt-label">
          {t.label}
        </label>
        <input
          id="bt-reauth-password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="bt-input"
          required
        />
      </div>
      {error ? (
        <p role="alert" className="bt-alert">
          {error}
        </p>
      ) : null}
      <button type="submit" className="bt-btn bt-btn-primary" disabled={busy || !password}>
        {busy ? t.busy : t.submit}
      </button>
    </form>
  );
}
