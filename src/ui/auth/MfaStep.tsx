'use client';

import { useEffect, useState } from 'react';
import { callBarbetheusApi, type AdminSessionCredentials } from '@/ui/admin/api-client';

type Locale = 'es' | 'en';

const COPY = {
  es: {
    loading: 'Comprobando tu segundo factor…',
    enrollTitle: 'Protege tu cuenta con un autenticador',
    enrollIntro:
      'Las cuentas de propietario requieren verificación en dos pasos. Usa Google Authenticator, Microsoft Authenticator, 1Password o similar.',
    enrollStart: 'Configurar autenticador',
    enrollStarting: 'Generando clave…',
    secretLabel: 'Clave de configuración (cópiala en tu app)',
    openApp: 'Abrir en mi app autenticadora',
    confirmHelp: 'Escribe el código de 6 dígitos que muestra tu app para terminar.',
    challengeTitle: 'Verificación en dos pasos',
    challengeHelp: 'Escribe el código de 6 dígitos de tu app autenticadora.',
    codeLabel: 'Código de 6 dígitos',
    verify: 'Verificar',
    verifying: 'Verificando…',
    invalidCode: 'Ingresa un código numérico de 6 dígitos.',
    wrongCode: 'Código incorrecto o vencido. Inténtalo con el siguiente código.',
    locked: 'Demasiados intentos. Espera 15 minutos e inténtalo de nuevo.',
    generic: 'No se pudo completar la verificación.',
  },
  en: {
    loading: 'Checking your second factor…',
    enrollTitle: 'Protect your account with an authenticator',
    enrollIntro:
      'Owner accounts require two-step verification. Use Google Authenticator, Microsoft Authenticator, 1Password or similar.',
    enrollStart: 'Set up authenticator',
    enrollStarting: 'Generating key…',
    secretLabel: 'Setup key (copy it into your app)',
    openApp: 'Open in my authenticator app',
    confirmHelp: 'Enter the 6-digit code shown by your app to finish.',
    challengeTitle: 'Two-step verification',
    challengeHelp: 'Enter the 6-digit code from your authenticator app.',
    codeLabel: '6-digit code',
    verify: 'Verify',
    verifying: 'Verifying…',
    invalidCode: 'Enter a 6-digit numeric code.',
    wrongCode: 'Wrong or expired code. Try the next code.',
    locked: 'Too many attempts. Wait 15 minutes and try again.',
    generic: 'Verification could not be completed.',
  },
} as const;

export interface MfaStepProps {
  readonly locale: Locale;
  readonly session: AdminSessionCredentials;
  /** `auto` asks the server whether an authenticator is already enrolled. */
  readonly mode: 'auto' | 'enroll' | 'challenge';
  readonly onVerified: () => void;
}

/**
 * Real TOTP step (SEC-005): enrolls an authenticator or answers the login challenge.
 * The setup secret is only ever held in component state and shown once.
 */
export function MfaStep({ locale, session, mode, onVerified }: MfaStepProps) {
  const t = COPY[locale];
  const [resolved, setResolved] = useState<'enroll' | 'challenge' | null>(
    mode === 'auto' ? null : mode,
  );
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== 'auto') return;
    let cancelled = false;
    void callBarbetheusApi<{ enrolled: boolean }>({
      path: '/iam/mfa',
      method: 'GET',
      session,
      locale,
    }).then((res) => {
      if (!cancelled) setResolved(res.ok && res.data?.enrolled ? 'challenge' : 'enroll');
    });
    return () => {
      cancelled = true;
    };
  }, [mode, session, locale]);

  async function startEnrollment() {
    setBusy(true);
    setError(null);
    const res = await callBarbetheusApi<{ secret: string; otpauthUri: string }>({
      path: '/iam/mfa/totp/enroll',
      method: 'POST',
      session,
      locale,
      body: {},
    });
    setBusy(false);
    if (res.ok && res.data) setSetup(res.data);
    else setError(t.generic);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^\d{6}$/.test(code.trim())) {
      setError(t.invalidCode);
      return;
    }
    setBusy(true);
    setError(null);
    const res = await callBarbetheusApi({
      path: resolved === 'enroll' ? '/iam/mfa/totp/confirm' : '/iam/mfa/verify',
      method: 'POST',
      session,
      locale,
      body: { code: code.trim() },
    });
    setBusy(false);
    if (res.ok) {
      setCode('');
      setSetup(null);
      onVerified();
      return;
    }
    setError(res.status === 429 ? t.locked : res.status === 401 ? t.wrongCode : t.generic);
  }

  if (resolved === null) {
    return (
      <p role="status" className="bt-tagline">
        {t.loading}
      </p>
    );
  }

  const showCodeForm = resolved === 'challenge' || setup !== null;

  return (
    <section className="bt-stack" aria-labelledby="bt-mfa-title">
      <h2 id="bt-mfa-title" className="bt-section-title">
        {resolved === 'enroll' ? t.enrollTitle : t.challengeTitle}
      </h2>
      {resolved === 'enroll' && !setup ? (
        <>
          <p className="bt-tagline">{t.enrollIntro}</p>
          <button
            type="button"
            className="bt-btn bt-btn-primary"
            onClick={() => void startEnrollment()}
            disabled={busy}
          >
            {busy ? t.enrollStarting : t.enrollStart}
          </button>
        </>
      ) : null}
      {setup ? (
        <div className="bt-stack">
          <p id="bt-mfa-secret-label" className="bt-label">
            {t.secretLabel}
          </p>
          <code aria-labelledby="bt-mfa-secret-label" style={{ wordBreak: 'break-all' }}>
            {setup.secret.replace(/(.{4})/g, '$1 ').trim()}
          </code>
          <a className="bt-link" href={setup.otpauthUri}>
            {t.openApp}
          </a>
          <p className="bt-tagline">{t.confirmHelp}</p>
        </div>
      ) : null}
      {resolved === 'challenge' ? <p className="bt-tagline">{t.challengeHelp}</p> : null}
      {showCodeForm ? (
        <form onSubmit={(e) => void submit(e)} noValidate>
          <div className="bt-field">
            <label htmlFor="bt-mfa-code" className="bt-label">
              {t.codeLabel}
            </label>
            <input
              id="bt-mfa-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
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
            {busy ? t.verifying : t.verify}
          </button>
        </form>
      ) : error ? (
        <p role="alert" className="bt-alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
