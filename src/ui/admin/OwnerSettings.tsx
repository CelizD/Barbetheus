'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { SubscriptionView } from '@/modules/core/application/subscription-service';
import type { SafeBrandingInput } from '@/modules/core/domain/branding';
import { callBarbetheusApi, formatMinorMoney, type AdminSessionCredentials } from './api-client';
import { Badge } from '@/ui/components/Badge';
import { CashIcon, GlobeIcon, SettingsIcon } from '@/ui/components/Icons';

interface Profile extends SafeBrandingInput {
  readonly slug: string;
  readonly publicEnabled: boolean;
}

const labels = {
  trialing: ['En prueba', 'Free trial'],
  active: ['Activa', 'Active'],
  past_due: ['Pago pendiente', 'Payment due'],
  suspended: ['Suspendida', 'Suspended'],
  canceled: ['Cancelada', 'Canceled'],
} as const;

export function OwnerSettings({
  session,
  locale,
  fetchImpl,
  onSaved,
}: {
  readonly session: AdminSessionCredentials;
  readonly locale: 'es' | 'en';
  readonly fetchImpl?: typeof fetch;
  readonly onSaved?: (profile: Profile) => void;
}) {
  const es = locale === 'es';
  const [profile, setProfile] = useState<Profile | null>(null);
  const [subscription, setSubscription] = useState<SubscriptionView | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let canceled = false;
    setLoading(true);
    setProfile(null);
    setSubscription(null);
    setMessage(null);
    const options = {
      method: 'GET' as const,
      session,
      locale,
      ...(fetchImpl ? { fetchImpl } : {}),
    };
    void Promise.all([
      callBarbetheusApi<Profile>({ ...options, path: '/owner/settings' }),
      callBarbetheusApi<SubscriptionView>({ ...options, path: '/subscriptions' }),
    ]).then(([p, s]) => {
      if (canceled) return;
      if (p.ok && p.data) setProfile(p.data);
      if (s.ok && s.data) setSubscription(s.data);
      if (!p.ok || !s.ok || !p.data || !s.data) {
        setMessage({
          error: true,
          text: es
            ? 'No se pudo cargar toda la configuración. Intenta de nuevo.'
            : 'Some settings could not be loaded. Try again.',
        });
      }
      setLoading(false);
    });
    return () => {
      canceled = true;
    };
  }, [session, locale, es, fetchImpl, retry]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profile || saving) return;
    setSaving(true);
    setMessage(null);
    const result = await callBarbetheusApi({
      path: '/owner/settings',
      method: 'PUT',
      session,
      locale,
      body: profile,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    setSaving(false);
    if (result.ok) {
      onSaved?.(profile);
      setMessage({ error: false, text: es ? 'Cambios guardados.' : 'Changes saved.' });
    } else {
      const security =
        result.errorCode === 'MFA_REQUIRED' || result.errorCode === 'REAUTH_REQUIRED';
      setMessage({
        error: true,
        text: security
          ? es
            ? 'Confirma tu identidad en Seguridad de la cuenta antes de guardar.'
            : 'Confirm your identity in Account security before saving.'
          : es
            ? 'No se guardaron los cambios. Revisa los datos e inténtalo de nuevo.'
            : 'Changes were not saved. Check the fields and try again.',
      });
    }
  }

  return (
    <section className="bt-owner-settings" aria-labelledby="settings-heading">
      <header className="bt-owner-page-heading">
        <h1 id="settings-heading">{es ? 'Configuración de tu barbería' : 'Barbershop settings'}</h1>
        <p>
          {es
            ? 'Administra tu perfil, reservas y suscripción.'
            : 'Manage your profile, bookings and subscription.'}
        </p>
      </header>
      {loading && (
        <p role="status" className="bt-owner-notice">
          {es ? 'Cargando configuración…' : 'Loading settings…'}
        </p>
      )}
      {message && (
        <div className="bt-owner-notice" role={message.error ? 'alert' : 'status'}>
          {message.text}
        </div>
      )}
      {!loading && (!profile || !subscription) && (
        <button className="bt-btn" type="button" onClick={() => setRetry((v) => v + 1)}>
          {es ? 'Reintentar' : 'Retry'}
        </button>
      )}
      <div className="bt-owner-settings-grid">
        {profile && (
          <form className="bt-card bt-owner-profile" onSubmit={(e) => void save(e)}>
            <div className="bt-owner-card-head">
              <span className="bt-owner-icon">
                <GlobeIcon />
              </span>
              <div>
                <h2>{es ? 'Perfil y reservas' : 'Profile & bookings'}</h2>
                <p>
                  {es
                    ? 'Así aparece tu negocio ante tus clientes.'
                    : 'How customers see your business.'}
                </p>
              </div>
            </div>
            <label className="bt-field">
              <span className="bt-label">{es ? 'Nombre comercial' : 'Business name'}</span>
              <input
                className="bt-input"
                value={profile.displayName}
                required
                minLength={2}
                maxLength={120}
                disabled={saving}
                onChange={(e) => setProfile({ ...profile, displayName: e.target.value })}
              />
            </label>
            <label className="bt-field">
              <span className="bt-label">{es ? 'Enlace de reservas' : 'Booking link'}</span>
              <div className="bt-owner-booking-link">
                <span>/book/{profile.slug}</span>
                {profile.publicEnabled && (
                  <Link href={`/book/${profile.slug}`}>
                    {es ? 'Abrir portal' : 'Open portal'} ↗
                  </Link>
                )}
              </div>
            </label>
            <label className="bt-field">
              <span className="bt-label">
                {es ? 'Política de cancelación' : 'Cancellation policy'}
              </span>
              <textarea
                className="bt-input"
                rows={3}
                value={profile.bookingPolicyText}
                minLength={5}
                maxLength={500}
                required
                disabled={saving}
                onChange={(e) => setProfile({ ...profile, bookingPolicyText: e.target.value })}
              />
            </label>
            <div className="bt-owner-form-footer">
              <button type="submit" className="bt-btn bt-btn-primary" disabled={saving}>
                {saving ? (es ? 'Guardando…' : 'Saving…') : es ? 'Guardar cambios' : 'Save changes'}
              </button>
              <Badge tone={profile.publicEnabled ? 'success' : 'neutral'}>
                {profile.publicEnabled
                  ? es
                    ? 'Portal publicado'
                    : 'Portal published'
                  : es
                    ? 'Portal no publicado'
                    : 'Portal unpublished'}
              </Badge>
            </div>
          </form>
        )}
        <div className="bt-owner-settings-side">
          {subscription && (
            <article className="bt-card bt-owner-plan">
              <div className="bt-owner-card-head">
                <span className="bt-owner-icon">
                  <CashIcon />
                </span>
                <div>
                  <h2>{es ? 'Tu suscripción' : 'Your subscription'}</h2>
                  <p>{es ? 'Plan y uso actual' : 'Current plan and usage'}</p>
                </div>
              </div>
              <div className="bt-owner-plan-summary">
                <div>
                  <h3>
                    {subscription.planCode.charAt(0).toUpperCase() + subscription.planCode.slice(1)}
                  </h3>
                  <p>
                    <strong>
                      {formatMinorMoney(
                        subscription.monthlyPriceMinor,
                        subscription.currency,
                        locale,
                      )}
                    </strong>{' '}
                    {subscription.currency}/{es ? 'mes' : 'mo'}
                  </p>
                </div>
                <Badge
                  tone={
                    subscription.effectiveStatus === 'active'
                      ? 'success'
                      : subscription.effectiveStatus === 'trialing'
                        ? 'neutral'
                        : 'warning'
                  }
                >
                  {labels[subscription.effectiveStatus][es ? 0 : 1]}
                </Badge>
              </div>
              <div className="bt-owner-usage">
                {[
                  [
                    es ? 'Sucursales' : 'Branches',
                    subscription.usage.activeBranches,
                    subscription.maxBranches,
                  ],
                  [
                    es ? 'Personal' : 'Staff',
                    subscription.usage.activeStaff,
                    subscription.maxStaff,
                  ],
                ].map(([name, used, max]) => (
                  <div key={name}>
                    <div>
                      <span>{name}</span>
                      <strong>
                        {used} / {max}
                      </strong>
                    </div>
                    <progress value={Number(used)} max={Number(max)} aria-label={String(name)} />
                  </div>
                ))}
              </div>
              <p className="bt-owner-renewal">
                {subscription.effectiveStatus === 'trialing'
                  ? es
                    ? 'Fin de prueba:'
                    : 'Trial ends:'
                  : es
                    ? 'Fin del periodo:'
                    : 'Period ends:'}{' '}
                <strong>
                  {new Intl.DateTimeFormat(es ? 'es-MX' : 'en-US', {
                    dateStyle: 'medium',
                    timeZone: 'UTC',
                  }).format(new Date(subscription.currentPeriodEnd))}
                </strong>
              </p>
              <Link className="bt-btn bt-btn-primary" href="/billing">
                {es ? 'Gestionar mi plan' : 'Manage my plan'}
              </Link>
            </article>
          )}
          <article className="bt-card bt-owner-security">
            <span className="bt-owner-icon">
              <SettingsIcon />
            </span>
            <div>
              <h2>{es ? 'Seguridad de la cuenta' : 'Account security'}</h2>
              <p>
                {es
                  ? 'Contraseña y verificación en dos pasos.'
                  : 'Password and two-step verification.'}
              </p>
              <Link href="/security">{es ? 'Gestionar seguridad' : 'Manage security'} ↗</Link>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
