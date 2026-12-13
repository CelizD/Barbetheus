'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { SubscriptionView } from '@/modules/core/application/subscription-service';
import { contrastRatio, type SafeBrandingInput } from '@/modules/core/domain/branding';
import { callBarbetheusApi, formatMinorMoney, type AdminSessionCredentials } from './api-client';
import { BookingSetupPanel } from './BookingSetupPanel';
import { ProviderSettings } from './ProviderSettings';
import { BranchBookingPolicy } from './BranchBookingPolicy';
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
  const [published, setPublished] = useState(false);
  const [subscription, setSubscription] = useState<SubscriptionView | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{
    error: boolean;
    text: string;
    security?: boolean;
    login?: boolean;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let canceled = false;
    setLoading(true);
    setProfile(null);
    setPublished(false);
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
      if (p.ok && p.data) {
        setProfile(p.data);
        setPublished(p.data.publicEnabled);
      }
      if (s.ok && s.data) setSubscription(s.data);
      if (!p.ok || !s.ok || !p.data || !s.data) {
        const failures = [p, s].filter((result) => !result.ok);
        const security = failures.some(
          (result) => result.errorCode === 'MFA_REQUIRED' || result.errorCode === 'REAUTH_REQUIRED',
        );
        const login = failures.some((result) => result.status === 401);
        const forbidden = failures.some((result) => result.status === 403);
        setMessage({
          error: true,
          security: security && !login,
          login,
          text: login
            ? es
              ? 'Tu sesión expiró. Inicia sesión nuevamente.'
              : 'Your session has expired. Sign in again.'
            : security
              ? es
                ? 'Verifica tu identidad en Seguridad de la cuenta para consultar la configuración y la suscripción.'
                : 'Verify your identity in Account security to view settings and subscription.'
              : forbidden
                ? es
                  ? 'Tu sesión no tiene permiso para consultar toda la configuración. Verifica tu cuenta y permisos.'
                  : 'Your session cannot view all settings. Check your account and permissions.'
                : es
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
      setPublished(profile.publicEnabled);
      onSaved?.(profile);
      setMessage({ error: false, text: es ? 'Cambios guardados.' : 'Changes saved.' });
    } else {
      const security =
        result.errorCode === 'MFA_REQUIRED' || result.errorCode === 'REAUTH_REQUIRED';
      setMessage({
        error: true,
        security,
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
          {message.security && (
            <div>
              <Link href="/security">
                {es ? 'Ir a seguridad de la cuenta' : 'Go to account security'}
              </Link>
            </div>
          )}
          {message.login && (
            <div>
              <Link href="/login">{es ? 'Iniciar sesión' : 'Sign in'}</Link>
            </div>
          )}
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
              <span className="bt-label">{es ? 'Eslogan' : 'Tagline'}</span>
              <input
                className="bt-input"
                value={profile.tagline}
                maxLength={200}
                onChange={(e) => setProfile({ ...profile, tagline: e.target.value })}
              />
            </label>
            <label className="bt-field">
              <span className="bt-label">{es ? 'Color de marca' : 'Brand color'}</span>
              <input
                type="color"
                value={profile.accentHex}
                onChange={(e) => setProfile({ ...profile, accentHex: e.target.value })}
              />
              <span>
                {contrastRatio(profile.accentHex, '#FFFFFF') < 4.5
                  ? es
                    ? 'Elige un color más oscuro para mantener el contraste.'
                    : 'Choose a darker color for contrast.'
                  : es
                    ? 'Contraste adecuado'
                    : 'Accessible contrast'}
              </span>
            </label>
            <label className="bt-field">
              <span className="bt-label">
                {es ? 'URL HTTPS del logotipo (opcional)' : 'HTTPS logo URL (optional)'}
              </span>
              <input
                className="bt-input"
                type="url"
                placeholder="https://"
                value={profile.logoUrl ?? ''}
                onChange={(e) => setProfile({ ...profile, logoUrl: e.target.value || null })}
              />
            </label>
            <div className="bt-growth-preview" style={{ borderTopColor: profile.accentHex }}>
              <span className="bt-label">{es ? 'Vista previa' : 'Preview'}</span>
              <h3>{profile.displayName}</h3>
              {profile.tagline && <p>{profile.tagline}</p>}
              <span
                className="bt-growth-preview-btn"
                style={{
                  background:
                    contrastRatio(profile.accentHex, '#FFFFFF') >= 4.5
                      ? profile.accentHex
                      : 'var(--bt-ink-950)',
                }}
              >
                {es ? 'Reservar cita' : 'Book appointment'}
              </span>
            </div>
            <label className="bt-field">
              <span className="bt-label">{es ? 'Enlace de reservas' : 'Booking link'}</span>
              <div className="bt-owner-booking-link">
                <span>/book/{profile.slug}</span>
                {published && (
                  <Link href={`/book/${profile.slug}`}>
                    {es ? 'Abrir portal' : 'Open portal'} ↗
                  </Link>
                )}
              </div>
            </label>
            <div className="bt-row">
              {published && (
                <Link className="bt-btn" href={`/kiosk/${profile.slug}`}>
                  {es ? 'Abrir autoservicio' : 'Open kiosk'}
                </Link>
              )}
              {session.branchId && (
                <Link
                  className="bt-btn"
                  href={`/tv/${profile.slug}?branchId=${encodeURIComponent(session.branchId)}`}
                >
                  {es ? 'Abrir turnero' : 'Open queue display'}
                </Link>
              )}
            </div>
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
            <label className="bt-field">
              <span>
                <input
                  type="checkbox"
                  checked={profile.publicEnabled}
                  disabled={saving}
                  onChange={(e) => setProfile({ ...profile, publicEnabled: e.target.checked })}
                />{' '}
                {es ? 'Publicar portal de reservas' : 'Publish booking portal'}
              </span>
            </label>
            <div className="bt-owner-form-footer">
              <button type="submit" className="bt-btn bt-btn-primary" disabled={saving}>
                {saving ? (es ? 'Guardando…' : 'Saving…') : es ? 'Guardar cambios' : 'Save changes'}
              </button>
              <Badge tone={published ? 'success' : 'neutral'}>
                {published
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
          <ProviderSettings
            session={session}
            locale={locale}
            {...(fetchImpl ? { fetchImpl } : {})}
          />
          {session.branchId && (
            <BranchBookingPolicy
              key={session.branchId}
              session={session as AdminSessionCredentials & { branchId: string }}
              locale={locale}
              {...(fetchImpl ? { fetchImpl } : {})}
            />
          )}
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
      {session.branchId && (
        <BookingSetupPanel
          key={session.branchId}
          session={session}
          branchId={session.branchId}
          locale={locale}
          {...(fetchImpl ? { fetchImpl } : {})}
        />
      )}
    </section>
  );
}
