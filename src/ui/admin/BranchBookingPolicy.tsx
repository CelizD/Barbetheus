'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { DepositPolicy } from '@/modules/booking/domain/deposits';
import { callBarbetheusApi, type AdminSessionCredentials } from './api-client';

type Policy = DepositPolicy & {
  configured: boolean;
  publicBookingEnabled: boolean;
  paidBookingPilotAvailable?: boolean;
  paidBookingEnabled?: boolean;
};

export function BranchBookingPolicy({
  session,
  locale,
  fetchImpl,
}: {
  session: AdminSessionCredentials & { branchId: string };
  locale: 'es' | 'en';
  fetchImpl?: typeof fetch;
}) {
  const es = locale === 'es';
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [pilot, setPilot] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [message, setMessage] = useState<{
    text: string;
    error: boolean;
    security?: boolean;
  } | null>(null);
  const branchId = session.branchId;
  useEffect(() => {
    let active = true;
    setPolicy(null);
    setMessage(null);
    void callBarbetheusApi<Policy>({
      path: '/bookings/deposit-policy?branchId=' + encodeURIComponent(branchId),
      method: 'GET',
      session,
      locale,
      ...(fetchImpl ? { fetchImpl } : {}),
    }).then((res) => {
      if (!active) return;
      if (res.ok && res.data) {
        setPolicy(res.data);
        setEnabled(!res.data.publicBookingEnabled);
        setPilot(Boolean(res.data.paidBookingEnabled));
        setDirty(false);
      } else
        setMessage({
          error: true,
          text: es
            ? 'No se pudo consultar la política de esta sucursal.'
            : 'Could not retrieve this branch’s policy.',
          security: res.errorCode === 'MFA_REQUIRED' || res.errorCode === 'REAUTH_REQUIRED',
        });
    });
    return () => {
      active = false;
    };
  }, [session, branchId, locale, es, fetchImpl, retry]);

  async function save() {
    if (!policy || busy) return;
    setBusy(true);
    setMessage(null);
    const result = await callBarbetheusApi<Policy>({
      path: '/bookings/deposit-policy',
      method: 'PUT',
      session,
      locale,
      body: { ...policy, branchId, enabled, paidBookingOptIn: enabled && pilot },
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    setBusy(false);
    if (result.ok && result.data) {
      setPolicy(result.data);
      setEnabled(!result.data.publicBookingEnabled);
      setPilot(Boolean(result.data.paidBookingEnabled));
      setDirty(false);
      setMessage({ error: false, text: es ? 'Política guardada.' : 'Policy saved.' });
    } else {
      const security =
        result.errorCode === 'MFA_REQUIRED' || result.errorCode === 'REAUTH_REQUIRED';
      setMessage({
        error: true,
        security,
        text: es
          ? 'No se guardó la política. Intenta nuevamente.'
          : 'The policy was not saved. Try again.',
      });
    }
  }
  return (
    <article className="bt-card bt-owner-profile bt-stack">
      <h2>{es ? 'Reservas de la sucursal activa' : 'Active branch reservations'}</h2>
      <p>
        {es
          ? 'Elige cómo aceptas reservas públicas en esta sucursal. Los anticipos reales aún no están disponibles; la prueba de Stripe requiere una cuenta de prueba conectada.'
          : 'Choose how this branch accepts public bookings. Live deposits are unavailable; the Stripe pilot requires a connected test account.'}
      </p>
      {message && (
        <div className="bt-owner-notice" role={message.error ? 'alert' : 'status'}>
          {message.text}
          {message.security && (
            <div>
              <Link href="/security">
                {es ? 'Ir a seguridad de la cuenta' : 'Go to account security'}
              </Link>
            </div>
          )}
        </div>
      )}
      {policy ? (
        <>
          <p>
            <strong>{es ? 'Política guardada:' : 'Saved policy:'}</strong>{' '}
            {policy.paidBookingEnabled
              ? es
                ? 'Anticipo en Stripe (prueba)'
                : 'Stripe deposit (test)'
              : policy.publicBookingEnabled
                ? es
                  ? 'Pago en la barbería'
                  : 'Pay at the shop'
                : es
                  ? 'No se aceptan reservas sin anticipo'
                  : 'No reservations without a deposit'}
          </p>
          <label className="bt-field">
            <span className="bt-label">{es ? 'Forma de pago' : 'Payment option'}</span>
            <select
              className="bt-input"
              disabled={busy}
              value={enabled ? (pilot ? 'pilot' : 'deposit') : 'shop'}
              onChange={(e) => {
                setEnabled(e.target.value !== 'shop');
                setPilot(e.target.value === 'pilot');
                setDirty(true);
              }}
            >
              <option value="deposit">
                {es
                  ? 'Exigir anticipo (reservas en línea pendientes de Stripe)'
                  : 'Require deposit (online booking pending Stripe)'}
              </option>
              {(policy.paidBookingPilotAvailable || policy.paidBookingEnabled) && (
                <option value="pilot" disabled={!policy.paidBookingPilotAvailable}>
                  {es ? 'Anticipo en Stripe (solo prueba)' : 'Stripe deposit (test only)'}
                </option>
              )}
              <option value="shop">
                {es
                  ? 'Permitir reservas y cobrar en la barbería'
                  : 'Allow bookings and collect at the shop'}
              </option>
            </select>
          </label>
          {enabled && pilot && (
            <fieldset disabled={busy} className="bt-stack">
              <legend>{es ? 'Importe del anticipo de prueba' : 'Test deposit amount'}</legend>
              <label className="bt-field">
                {es ? 'Tipo de importe' : 'Amount type'}
                <select
                  value={policy.mode}
                  onChange={(e) => {
                    setPolicy({
                      ...policy,
                      mode: e.target.value === 'fixed' ? 'fixed' : 'percent',
                    });
                    setDirty(true);
                  }}
                >
                  <option value="percent">{es ? 'Porcentaje' : 'Percentage'}</option>
                  <option value="fixed">{es ? 'Importe fijo' : 'Fixed amount'}</option>
                </select>
              </label>
              {policy.mode === 'percent' ? (
                <label>
                  {es ? 'Porcentaje (%)' : 'Percentage (%)'}{' '}
                  <input
                    type="number"
                    min="0.01"
                    max="100"
                    step="0.01"
                    value={policy.percentBps / 100}
                    onChange={(e) => {
                      setPolicy({
                        ...policy,
                        percentBps: Math.round(Number(e.target.value) * 100),
                      });
                      setDirty(true);
                    }}
                  />
                </label>
              ) : (
                <label>
                  {policy.currency}{' '}
                  <input
                    type="number"
                    min="0.01"
                    max="1000000"
                    step="0.01"
                    value={policy.fixedAmountMinor / 100}
                    onChange={(e) => {
                      setPolicy({
                        ...policy,
                        fixedAmountMinor: Math.round(Number(e.target.value) * 100),
                      });
                      setDirty(true);
                    }}
                  />
                </label>
              )}
              <p>
                {es
                  ? 'No procesa dinero real. Las devoluciones requieren revisión.'
                  : 'No real money is processed. Refunds require review.'}
              </p>
            </fieldset>
          )}
          <button
            className="bt-btn bt-btn-primary"
            type="button"
            disabled={busy || (policy.configured && !dirty)}
            onClick={() => void save()}
          >
            {es ? 'Guardar política de reservas' : 'Save booking policy'}
          </button>
          <p>
            {es
              ? 'Para recibir citas, publica el portal y configura los servicios, barberos y horarios de la sucursal.'
              : 'To receive bookings, publish your portal and configure this branch’s services, barbers and hours.'}
          </p>
        </>
      ) : message ? (
        <button className="bt-btn" type="button" onClick={() => setRetry((value) => value + 1)}>
          {es ? 'Reintentar' : 'Retry'}
        </button>
      ) : (
        <p role="status">{es ? 'Cargando política…' : 'Loading policy…'}</p>
      )}
    </article>
  );
}
