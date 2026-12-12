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
    recoveryToggle: 'Perdí mi autenticador: usar un código de recuperación',
    totpToggle: 'Usar el código de mi app autenticadora',
    recoveryLabel: 'Código de recuperación',
    recoveryHelp:
      'Escribe uno de los códigos de recuperación que guardaste. Cada uno sirve una sola vez.',
    invalidRecovery: 'Ingresa un código de recuperación válido (10 caracteres).',
    wrongRecovery: 'Código de recuperación incorrecto o ya usado.',
    savedTitle: 'Guarda tus códigos de recuperación',
    savedIntro:
      'Si pierdes tu autenticador, cada código te deja entrar una vez. Se muestran solo ahora: guárdalos en un lugar seguro (gestor de contraseñas o impresos).',
    savedDone: 'Ya los guardé',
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
    recoveryToggle: 'I lost my authenticator: use a recovery code',
    totpToggle: 'Use the code from my authenticator app',
    recoveryLabel: 'Recovery code',
    recoveryHelp: 'Enter one of the recovery codes you saved. Each one works only once.',
    invalidRecovery: 'Enter a valid recovery code (10 characters).',
    wrongRecovery: 'Recovery code is wrong or already used.',
    savedTitle: 'Save your recovery codes',
    savedIntro:
      'If you lose your authenticator, each code lets you in once. They are shown only now: store them somewhere safe (password manager or printed).',
    savedDone: 'I have saved them',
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
  const [useRecovery, setUseRecovery] = useState(false);
  const [issuedCodes, setIssuedCodes] = useState<readonly string[] | null>(null);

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
    const recoveryMode = resolved === 'challenge' && useRecovery;
    if (recoveryMode ? code.replace(/[\s-]/g, '').length !== 10 : !/^\d{6}$/.test(code.trim())) {
      setError(recoveryMode ? t.invalidRecovery : t.invalidCode);
      return;
    }
    setBusy(true);
    setError(null);
    const res = await callBarbetheusApi<{ recoveryCodes?: readonly string[] }>({
      path: resolved === 'enroll' ? '/iam/mfa/totp/confirm' : '/iam/mfa/verify',
      method: 'POST',
      session,
      locale,
      body: recoveryMode ? { recoveryCode: code.trim() } : { code: code.trim() },
    });
    setBusy(false);
    if (res.ok) {
      setCode('');
      setSetup(null);
      if (resolved === 'enroll' && res.data?.recoveryCodes?.length) {
        // Codes are shown exactly once; continue only after the user confirms they saved them.
        setIssuedCodes(res.data.recoveryCodes);
        return;
      }
      onVerified();
      return;
    }
    setError(
      res.status === 429
        ? t.locked
        : res.status === 401
          ? recoveryMode
            ? t.wrongRecovery
            : t.wrongCode
          : t.generic,
    );
  }

  if (issuedCodes) {
    return (
      <section className="bt-stack" aria-labelledby="bt-mfa-codes-title">
        <h2 id="bt-mfa-codes-title" className="bt-section-title">
          {t.savedTitle}
        </h2>
        <p className="bt-tagline">{t.savedIntro}</p>
        <ul
          aria-label={t.savedTitle}
          style={{ columns: 2, listStyle: 'none', padding: 0, fontFamily: 'monospace' }}
        >
          {issuedCodes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <button
          type="button"
          className="bt-btn bt-btn-primary"
          onClick={() => {
            setIssuedCodes(null);
            onVerified();
          }}
        >
          {t.savedDone}
        </button>
      </section>
    );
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
      {resolved === 'challenge' ? (
        <p className="bt-tagline">{useRecovery ? t.recoveryHelp : t.challengeHelp}</p>
      ) : null}
      {showCodeForm ? (
        <form onSubmit={(e) => void submit(e)} noValidate>
          <div className="bt-field">
            <label htmlFor="bt-mfa-code" className="bt-label">
              {resolved === 'challenge' && useRecovery ? t.recoveryLabel : t.codeLabel}
            </label>
            <input
              id="bt-mfa-code"
              type="text"
              inputMode={resolved === 'challenge' && useRecovery ? 'text' : 'numeric'}
              autoComplete="one-time-code"
              maxLength={resolved === 'challenge' && useRecovery ? 16 : 6}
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
          {resolved === 'challenge' ? (
            <button
              type="button"
              className="bt-btn bt-btn-ghost"
              onClick={() => {
                setUseRecovery((v) => !v);
                setCode('');
                setError(null);
              }}
            >
              {useRecovery ? t.totpToggle : t.recoveryToggle}
            </button>
          ) : null}
        </form>
      ) : error ? (
        <p role="alert" className="bt-alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
