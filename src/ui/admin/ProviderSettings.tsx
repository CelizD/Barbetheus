'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { callBarbetheusApi, type AdminSessionCredentials } from './api-client';
import type { ConnectStatus } from '@/modules/booking/application/stripe-connect-service';

type WhatsAppStatus = { configured: boolean; enabled: boolean };
export function ProviderSettings({
  session,
  locale,
  fetchImpl,
}: {
  session: AdminSessionCredentials;
  locale: 'es' | 'en';
  fetchImpl?: typeof fetch;
}) {
  const es = locale === 'es';
  const [stripe, setStripe] = useState<ConnectStatus | null>(null);
  const [wa, setWa] = useState<WhatsAppStatus | null>(null);
  const [country, setCountry] = useState<'MX' | 'US'>('MX');
  const [stripeError, setStripeError] = useState('');
  const [waError, setWaError] = useState('');
  const [security, setSecurity] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'stripe' | 'wa' | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let alive = true;
    setStripe(null);
    setWa(null);
    setLoading(true);
    setStripeError('');
    setWaError('');
    setSecurity(false);
    const options = { session, locale, ...(fetchImpl ? { fetchImpl } : {}) };
    void Promise.all([
      callBarbetheusApi<ConnectStatus>({
        ...options,
        path: '/bookings/stripe-connect',
        method: 'GET',
      }),
      callBarbetheusApi<WhatsAppStatus>({ ...options, path: '/bookings/whatsapp', method: 'GET' }),
    ]).then(([s, w]) => {
      if (!alive) return;
      setLoading(false);
      if (s.ok && s.data && typeof s.data.state === 'string') {
        setStripe(s.data);
        if (s.data.country) setCountry(s.data.country);
      } else setStripeError(es ? 'No se pudo consultar Stripe.' : 'Could not load Stripe.');
      if (w.ok && w.data && typeof w.data.configured === 'boolean') setWa(w.data);
      else setWaError(es ? 'No se pudo consultar WhatsApp.' : 'Could not load WhatsApp.');
      setSecurity(
        [s.errorCode, w.errorCode].some((c) => c === 'MFA_REQUIRED' || c === 'REAUTH_REQUIRED'),
      );
    });
    return () => {
      alive = false;
    };
  }, [session, locale, es, fetchImpl, reload]);
  const options = { session, locale, ...(fetchImpl ? { fetchImpl } : {}) };
  async function connect() {
    if (busy) return;
    setBusy('stripe');
    setStripeError('');
    setSecurity(false);
    const response = await callBarbetheusApi<{ url: string; expiresAt: number }>({
      ...options,
      path: '/bookings/stripe-connect',
      method: 'POST',
      body: { country },
    });
    setBusy(null);
    if (response.ok && response.data?.url) {
      try {
        const url = new URL(response.data.url);
        if (
          url.protocol !== 'https:' ||
          url.hostname !== 'connect.stripe.com' ||
          url.port ||
          url.username ||
          url.password
        )
          throw Error();
        window.location.assign(url.href);
        return;
      } catch {
        /* invalid provider response; do not redirect */
      }
    }
    setStripeError(
      es
        ? 'No se pudo iniciar el alta. Actualiza el estado o confirma tu identidad.'
        : 'Could not start onboarding. Refresh status or confirm your identity.',
    );
    setSecurity(response.errorCode === 'MFA_REQUIRED' || response.errorCode === 'REAUTH_REQUIRED');
  }
  async function toggleWA() {
    if (busy || !wa) return;
    setBusy('wa');
    setWaError('');
    const response = await callBarbetheusApi<WhatsAppStatus>({
      ...options,
      path: '/bookings/whatsapp',
      method: 'PUT',
      body: { enabled: !wa.enabled },
    });
    setBusy(null);
    if (response.ok && response.data && typeof response.data.enabled === 'boolean')
      setWa(response.data);
    else {
      setWaError(es ? 'No se guardó la configuración.' : 'Settings were not saved.');
      setSecurity(
        response.errorCode === 'MFA_REQUIRED' || response.errorCode === 'REAUTH_REQUIRED',
      );
    }
  }
  const stripeLabels: Record<ConnectStatus['state'], [string, string]> = {
    not_configured: ['No configurado por VORANTHEUS', 'Not configured by VORANTHEUS'],
    not_linked: ['Sin cuenta vinculada', 'No linked account'],
    onboarding: ['Alta pendiente', 'Onboarding pending'],
    ready: ['Cuenta verificada por Stripe', 'Account verified by Stripe'],
    unavailable: ['No se pudo verificar la cuenta', 'Could not verify the account'],
    reconciliation_required: ['Requiere revisión de soporte', 'Support review required'],
  };
  return (
    <article className="bt-card bt-stack">
      <h2>{es ? 'Pagos y avisos' : 'Payments and notifications'}</h2>
      {loading && <p role="status">{es ? 'Consultando configuración…' : 'Loading settings…'}</p>}
      {security && <Link href="/security">{es ? 'Confirmar identidad' : 'Confirm identity'}</Link>}
      <section className="bt-stack" aria-label="Stripe Connect">
        <h3>Stripe Connect</h3>
        {stripeError && <p role="alert">{stripeError}</p>}
        {stripe && (
          <>
            <strong>
              {stripeLabels[stripe.state]?.[es ? 0 : 1] ?? (es ? 'No disponible' : 'Unavailable')}
            </strong>
            {stripe.livemode === false && (
              <p>
                {es ? 'Entorno de pruebas. No acepta dinero real.' : 'Test mode. No real money.'}
              </p>
            )}
            <p>
              {es
                ? 'Tu barbería tiene su propia cuenta de Stripe. Los cobros de anticipos aún no están habilitados en BARBETHEUS.'
                : 'Your shop has its own Stripe account. Booking deposits are not yet enabled in BARBETHEUS.'}
            </p>
            {['not_linked', 'onboarding'].includes(stripe.state) && (
              <>
                <label className="bt-field">
                  <span className="bt-label">{es ? 'País de la cuenta' : 'Account country'}</span>
                  <select
                    className="bt-input"
                    value={country}
                    disabled={busy !== null || !!stripe.country}
                    onChange={(e) => setCountry(e.target.value === 'US' ? 'US' : 'MX')}
                  >
                    <option value="MX">{es ? 'México' : 'Mexico'}</option>
                    <option value="US">{es ? 'Estados Unidos' : 'United States'}</option>
                  </select>
                </label>
                <button
                  className="bt-btn bt-btn-primary"
                  disabled={busy !== null}
                  onClick={() => void connect()}
                >
                  {stripe.state === 'onboarding'
                    ? es
                      ? 'Continuar alta'
                      : 'Continue onboarding'
                    : es
                      ? 'Configurar mi cuenta Stripe'
                      : 'Set up my Stripe account'}
                </button>
              </>
            )}
            {stripe.state === 'ready' && (
              <p>
                {es
                  ? 'Stripe ha confirmado que la cuenta admite cobros y retiros. La reserva con anticipo permanece cerrada hasta completar conciliación y caja.'
                  : 'Stripe has verified charges and payouts. Online deposits remain closed until reconciliation and checkout are complete.'}
              </p>
            )}
          </>
        )}
      </section>
      <section className="bt-stack" aria-label="WhatsApp Business">
        <h3>WhatsApp Business</h3>
        {waError && <p role="alert">{waError}</p>}
        {wa && (
          <>
            <strong>
              {wa.configured
                ? wa.enabled
                  ? es
                    ? 'Avisos habilitados'
                    : 'Notifications enabled'
                  : es
                    ? 'Avisos desactivados'
                    : 'Notifications disabled'
                : es
                  ? 'Proveedor no habilitado'
                  : 'Provider not enabled'}
            </strong>
            <p>
              {es
                ? 'Confirmaciones, cambios y recordatorios solo para clientes que autorizaron WhatsApp. Registra el consentimiento en Clientes.'
                : 'Confirmations, updates and reminders only for clients who consent to WhatsApp. Record consent in Customers.'}
            </p>
            {wa.configured && (
              <button className="bt-btn" disabled={busy !== null} onClick={() => void toggleWA()}>
                {wa.enabled
                  ? es
                    ? 'Desactivar avisos'
                    : 'Disable notifications'
                  : es
                    ? 'Habilitar avisos'
                    : 'Enable notifications'}
              </button>
            )}
          </>
        )}
      </section>
      <button
        className="bt-btn"
        disabled={loading || busy !== null}
        onClick={() => setReload((v) => v + 1)}
      >
        {es ? 'Actualizar estado' : 'Refresh status'}
      </button>
    </article>
  );
}
