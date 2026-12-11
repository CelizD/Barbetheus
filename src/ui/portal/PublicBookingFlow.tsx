'use client';

import { useState } from 'react';
import { formatMoney, type Locale } from '@/shared/i18n/messages';
import type { CurrencyCode } from '@/shared/kernel/money';
import { Badge } from '@/ui/components/Badge';
import { BrandMark, CalendarIcon, CheckIcon } from '@/ui/components/Icons';
import { BarberProfilesShowcase } from '@/ui/barbers/BarberProfilesShowcase';
import {
  DEFAULT_DEPOSIT_POLICY,
  calculateDepositQuote,
  type DepositPolicy,
} from '@/modules/booking/domain/deposits';
import { VIP_MEMBERSHIP_PLANS } from '@/modules/sales/domain/vip-memberships';

export interface PortalBranchOption {
  readonly id: string;
  readonly name: string;
  readonly timeZone: string;
  readonly currency: CurrencyCode;
}

export interface PortalServiceOption {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly durationMinutes: number;
  readonly priceMinor: number;
  readonly currency: CurrencyCode;
  readonly branchIds: readonly string[];
}

export interface PublicBookingFlowProps {
  readonly slug?: string;
  readonly displayName: string;
  readonly tagline: string;
  readonly bookingPolicyText: string;
  readonly branches: readonly PortalBranchOption[];
  readonly services: readonly PortalServiceOption[];
  readonly locale?: Locale;
  readonly depositPolicy?: DepositPolicy;
}

type BookingStep = 'branch' | 'service' | 'details' | 'review' | 'confirmed';

const STEP_LABELS: Record<
  Locale,
  readonly { readonly key: BookingStep; readonly label: string }[]
> = {
  es: [
    { key: 'branch', label: '1. Sucursal' },
    { key: 'service', label: '2. Servicio' },
    { key: 'details', label: '3. Datos y consentimiento' },
    { key: 'review', label: '4. Revisión y confirmación' },
  ],
  en: [
    { key: 'branch', label: '1. Branch' },
    { key: 'service', label: '2. Service' },
    { key: 'details', label: '3. Details & consent' },
    { key: 'review', label: '4. Review & confirm' },
  ],
};

/**
 * Accessible public reservation wizard (UI_UX_DESIGN_SYSTEM.md §5 & §8, WCAG 2.2 AA).
 * Never stores PII in URLs and clearly states availability is confirmed only by the server.
 */
export function PublicBookingFlow({
  slug = 'barberia-roma',
  displayName,
  tagline,
  bookingPolicyText,
  branches,
  services,
  locale = 'es',
  depositPolicy = DEFAULT_DEPOSIT_POLICY,
}: PublicBookingFlowProps) {
  const [step, setStep] = useState<BookingStep>('branch');
  const [selectedBranchId, setSelectedBranchId] = useState<string>(branches[0]?.id ?? '');
  const [selectedServiceId, setSelectedServiceId] = useState<string>('');
  const [selectedBarberName, setSelectedBarberName] = useState<string | null>(null);
  const [selectedVipPlanId, setSelectedVipPlanId] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [transactionalConsent, setTransactionalConsent] = useState(true);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const selectedBranch = branches.find((b) => b.id === selectedBranchId) ?? null;
  const branchServices = services.filter((s) => s.branchIds.includes(selectedBranchId));
  const selectedService = branchServices.find((s) => s.id === selectedServiceId) ?? null;
  const depositQuote = selectedService
    ? calculateDepositQuote(selectedService.priceMinor, {
        ...depositPolicy,
        currency: selectedService.currency,
      })
    : null;

  const isEs = locale === 'es';
  const steps = STEP_LABELS[locale];

  const handleContinueFromDetails = () => {
    if (customerName.trim().length < 2) {
      setValidationError(
        isEs ? 'Ingresa tu nombre completo para continuar.' : 'Enter your full name to continue.',
      );
      return;
    }
    setValidationError(null);
    setStep('review');
  };

  return (
    <div>
      <header className="bt-topbar">
        <div className="bt-topbar-inner">
          <div className="bt-brand-wrap">
            <BrandMark />
            <div>
              <h1 className="bt-brand">{displayName}</h1>
              {tagline ? (
                <p className="bt-tagline" style={{ margin: 0 }}>
                  {tagline}
                </p>
              ) : null}
            </div>
          </div>
          <div className="bt-row">
            <a href={`/book/${slug}/client`} className="bt-btn">
              {isEs ? 'Mis citas y sellos' : 'My visits & stamps'}
            </a>
            <Badge tone="success">
              {isEs ? 'Reservación en línea 24/7' : '24/7 Online booking'}
            </Badge>
          </div>
        </div>
      </header>

      <div className="bt-booking-shell">
        <nav aria-label={isEs ? 'Pasos de reservación' : 'Booking steps'}>
          <ol className="bt-stepper">
            {steps.map((item) => (
              <li
                key={item.key}
                aria-current={step === item.key ? 'step' : undefined}
                className="bt-step-pill"
              >
                {item.label}
              </li>
            ))}
          </ol>
        </nav>

        <div className="bt-booking-grid">
          <main id="main-content">
            {step === 'branch' ? (
              <section aria-labelledby="step-branch-title" className="bt-stack">
                <div>
                  <h2 id="step-branch-title" className="bt-page-title">
                    {isEs ? 'Elige una sucursal' : 'Choose a branch'}
                  </h2>
                  <p className="bt-section-desc" style={{ marginBottom: 0 }}>
                    {isEs
                      ? 'Selecciona la ubicación donde quieres agendar tu corte.'
                      : 'Select the location where you want to book your visit.'}
                  </p>
                </div>
                <div className="bt-stack">
                  {branches.map((branch) => (
                    <button
                      key={branch.id}
                      type="button"
                      className="bt-booking-option"
                      onClick={() => {
                        setSelectedBranchId(branch.id);
                        setSelectedServiceId('');
                        setStep('service');
                      }}
                    >
                      <div>
                        <div className="bt-card-value">{branch.name}</div>
                        <div className="bt-tagline" style={{ marginTop: 4 }}>
                          {branch.timeZone} · {branch.currency}
                        </div>
                      </div>
                      <span className="bt-booking-cta-chip">{isEs ? 'Elegir →' : 'Select →'}</span>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            {step === 'service' ? (
              <section aria-labelledby="step-service-title" className="bt-stack">
                <div className="bt-row" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <h2 id="step-service-title" className="bt-page-title">
                      {isEs ? 'Elige un servicio' : 'Choose a service'}
                    </h2>
                    <p className="bt-section-desc" style={{ marginBottom: 0 }}>
                      {selectedBranch?.name}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="bt-btn bt-btn-ghost"
                    onClick={() => setStep('branch')}
                  >
                    {isEs ? 'Cambiar sucursal' : 'Change branch'}
                  </button>
                </div>

                <div className="bt-stack">
                  {branchServices.map((service) => (
                    <button
                      key={service.id}
                      type="button"
                      className="bt-booking-option"
                      onClick={() => {
                        setSelectedServiceId(service.id);
                        setStep('details');
                      }}
                    >
                      <div>
                        <div className="bt-card-value">{service.name}</div>
                        {service.description && service.description !== service.name ? (
                          <div className="bt-tagline" style={{ marginTop: 2 }}>
                            {service.description}
                          </div>
                        ) : null}
                        <div className="bt-tagline" style={{ marginTop: 4 }}>
                          {service.durationMinutes} min
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div className="bt-booking-price">
                          {formatMoney(
                            { amount: service.priceMinor, currency: service.currency },
                            locale,
                          )}
                        </div>
                        <span className="bt-booking-cta-chip" style={{ marginTop: 6 }}>
                          {isEs ? 'Reservar' : 'Book'}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            {step === 'details' ? (
              <section aria-labelledby="step-details-title" className="bt-stack">
                <div className="bt-row" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <h2 id="step-details-title" className="bt-page-title">
                      {isEs ? 'Tus datos y consentimiento' : 'Your details & consent'}
                    </h2>
                    <p className="bt-section-desc" style={{ marginBottom: 0 }}>
                      {isEs
                        ? 'Solo te pedimos lo necesario para confirmar tu lugar.'
                        : 'We only ask for what is needed to confirm your appointment.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="bt-btn bt-btn-ghost"
                    onClick={() => setStep('service')}
                  >
                    {isEs ? 'Volver' : 'Back'}
                  </button>
                </div>

                {validationError ? (
                  <div role="alert" className="bt-alert">
                    {validationError}
                  </div>
                ) : null}

                <div className="bt-card">
                  <div className="bt-field">
                    <label htmlFor="bt-customer-name" className="bt-label">
                      {isEs ? 'Nombre completo *' : 'Full name *'}
                    </label>
                    <input
                      id="bt-customer-name"
                      name="customerName"
                      type="text"
                      required
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder={isEs ? 'Ej. Carlos López' : 'e.g. Alex Carter'}
                      className="bt-input"
                    />
                  </div>

                  <div className="bt-field">
                    <label htmlFor="bt-customer-email" className="bt-label">
                      {isEs ? 'Correo electrónico' : 'Email address'}
                    </label>
                    <input
                      id="bt-customer-email"
                      name="customerEmail"
                      type="email"
                      value={customerEmail}
                      onChange={(e) => setCustomerEmail(e.target.value)}
                      placeholder="correo@ejemplo.com"
                      className="bt-input"
                    />
                  </div>

                  <div className="bt-stack" style={{ marginBottom: 20 }}>
                    <label className="bt-checkbox-row">
                      <input
                        type="checkbox"
                        checked={transactionalConsent}
                        onChange={(e) => setTransactionalConsent(e.target.checked)}
                      />
                      <span>
                        {isEs
                          ? 'Acepto recibir confirmaciones y recordatorios de esta cita.'
                          : 'I agree to receive transactional confirmations and reminders for this booking.'}
                      </span>
                    </label>

                    <label className="bt-checkbox-row">
                      <input
                        type="checkbox"
                        checked={marketingConsent}
                        onChange={(e) => setMarketingConsent(e.target.checked)}
                      />
                      <span>
                        {isEs
                          ? 'Deseo recibir promociones y novedades (opcional).'
                          : 'I would like to receive promotions and updates (optional).'}
                      </span>
                    </label>
                  </div>

                  <button
                    type="button"
                    className="bt-btn bt-btn-primary"
                    style={{ width: '100%' }}
                    onClick={handleContinueFromDetails}
                  >
                    {isEs ? 'Revisar reservación' : 'Review booking'}
                  </button>
                </div>
              </section>
            ) : null}

            {step === 'review' && selectedBranch && selectedService ? (
              <section aria-labelledby="step-review-title" className="bt-stack">
                <h2 id="step-review-title" className="bt-page-title">
                  {isEs ? 'Revisión antes de confirmar' : 'Review before confirming'}
                </h2>
                <div className="bt-card bt-stack">
                  <div className="bt-summary-row">
                    <span className="bt-tagline" style={{ margin: 0 }}>
                      {isEs ? 'Sucursal' : 'Branch'}
                    </span>
                    <strong>{selectedBranch.name}</strong>
                  </div>
                  <div className="bt-summary-row">
                    <span className="bt-tagline" style={{ margin: 0 }}>
                      {isEs ? 'Servicio' : 'Service'}
                    </span>
                    <strong>
                      {selectedService.name} ({selectedService.durationMinutes} min)
                    </strong>
                  </div>
                  <div className="bt-summary-row">
                    <span className="bt-tagline" style={{ margin: 0 }}>
                      {isEs ? 'Cliente' : 'Customer'}
                    </span>
                    <strong>{customerName}</strong>
                  </div>
                  <div className="bt-summary-row">
                    <span>{isEs ? 'Total estimado' : 'Estimated total'}</span>
                    <span>
                      {formatMoney(
                        { amount: selectedService.priceMinor, currency: selectedService.currency },
                        locale,
                      )}
                    </span>
                  </div>
                  <p className="bt-citation" style={{ margin: 0 }}>
                    {isEs
                      ? 'La disponibilidad solo queda confirmada tras respuesta del servidor.'
                      : 'Availability is confirmed only upon server verification.'}
                  </p>
                  <div className="bt-row" style={{ justifyContent: 'space-between' }}>
                    <button
                      type="button"
                      className="bt-btn bt-btn-ghost"
                      onClick={() => setStep('details')}
                    >
                      {isEs ? 'Editar datos' : 'Edit details'}
                    </button>
                    <button
                      type="button"
                      className="bt-btn bt-btn-primary"
                      onClick={() => setStep('confirmed')}
                    >
                      {isEs ? 'Solicitar confirmación' : 'Request confirmation'}
                    </button>
                  </div>
                </div>
              </section>
            ) : null}

            {step === 'confirmed' ? (
              <section role="status" aria-live="polite" className="bt-card bt-stack">
                <div className="bt-row">
                  <span
                    className="bt-icon-box"
                    style={{ background: 'var(--bt-success-soft)', color: 'var(--bt-success)' }}
                  >
                    <CheckIcon />
                  </span>
                  <div>
                    <h2 className="bt-section-title" style={{ margin: 0 }}>
                      {isEs
                        ? 'Solicitud preparada para confirmación del servidor'
                        : 'Booking request ready'}
                    </h2>
                    <p className="bt-tagline" style={{ margin: 0 }}>
                      {selectedBranch?.name} · {selectedService?.name}
                    </p>
                  </div>
                </div>
              </section>
            ) : null}
          </main>

          <aside
            className="bt-booking-summary"
            aria-label={isEs ? 'Resumen de tu cita' : 'Booking summary'}
          >
            <div className="bt-row" style={{ justifyContent: 'space-between' }}>
              <span className="bt-section-title" style={{ margin: 0, fontSize: '1rem' }}>
                {isEs ? 'Resumen de tu cita' : 'Your booking'}
              </span>
              <CalendarIcon width={16} height={16} />
            </div>

            <div className="bt-summary-row">
              <span className="bt-tagline" style={{ margin: 0 }}>
                {isEs ? 'Barbería' : 'Barbershop'}
              </span>
              <strong style={{ fontSize: '0.875rem' }}>{displayName}</strong>
            </div>

            <div className="bt-summary-row">
              <span className="bt-tagline" style={{ margin: 0 }}>
                {isEs ? 'Sucursal' : 'Branch'}
              </span>
              <strong style={{ fontSize: '0.875rem' }}>
                {selectedBranch ? selectedBranch.name : '—'}
              </strong>
            </div>

            <div className="bt-summary-row">
              <span className="bt-tagline" style={{ margin: 0 }}>
                {isEs ? 'Servicio' : 'Service'}
              </span>
              <strong style={{ fontSize: '0.875rem' }}>
                {selectedService
                  ? `${selectedService.name} (${selectedService.durationMinutes} min)`
                  : isEs
                    ? 'Por elegir'
                    : 'Not selected'}
              </strong>
            </div>

            <div className="bt-summary-row">
              <span className="bt-tagline" style={{ margin: 0 }}>
                {isEs ? 'Barbero' : 'Barber'}
              </span>
              <strong style={{ fontSize: '0.875rem' }}>
                {selectedBarberName ?? (isEs ? 'Cualquiera disponible' : 'Any available')}
              </strong>
            </div>

            <div className="bt-summary-row">
              <span>{isEs ? 'Total' : 'Total'}</span>
              <span>
                {selectedService
                  ? formatMoney(
                      { amount: selectedService.priceMinor, currency: selectedService.currency },
                      locale,
                    )
                  : '—'}
              </span>
            </div>

            {depositQuote && depositQuote.depositRequired ? (
              <>
                <div className="bt-summary-row">
                  <span className="bt-tagline" style={{ margin: 0 }}>
                    {isEs ? 'Anticipo en línea (seña)' : 'Online deposit'}
                  </span>
                  <strong style={{ fontSize: '0.875rem', color: 'var(--bt-accent)' }}>
                    {formatMoney(
                      { amount: depositQuote.depositMinor, currency: depositQuote.currency },
                      locale,
                    )}
                  </strong>
                </div>
                <div className="bt-summary-row">
                  <span className="bt-tagline" style={{ margin: 0 }}>
                    {isEs ? 'Saldo en barbería' : 'Balance at shop'}
                  </span>
                  <strong style={{ fontSize: '0.875rem' }}>
                    {formatMoney(
                      { amount: depositQuote.balanceAtShopMinor, currency: depositQuote.currency },
                      locale,
                    )}
                  </strong>
                </div>
              </>
            ) : null}

            <p className="bt-citation" style={{ margin: 0 }}>
              {bookingPolicyText}
            </p>
          </aside>
        </div>

        <BarberProfilesShowcase
          locale={locale}
          selectedBarberName={selectedBarberName}
          onSelectBarber={(name) => setSelectedBarberName(name)}
        />

        <section
          aria-labelledby="vip-club-heading"
          className="bt-stack"
          style={{ marginTop: '40px' }}
        >
          <div className="bt-panel-header">
            <div>
              <h2 id="vip-club-heading" className="bt-page-title" style={{ margin: 0 }}>
                {isEs ? 'Club VIP — Membresías mensuales' : 'VIP Club — Monthly memberships'}
              </h2>
              <p className="bt-section-desc" style={{ margin: '4px 0 0' }}>
                {isEs
                  ? 'Ahorra en tus cortes del mes, evita anticipos y canjea visitas directo en recepción.'
                  : 'Save on monthly cuts, skip deposits, and redeem visits at the front desk.'}
              </p>
            </div>
          </div>

          <div className="bt-vip-grid">
            {VIP_MEMBERSHIP_PLANS.map((plan) => {
              const isSelected = selectedVipPlanId === plan.id;
              return (
                <article
                  key={plan.id}
                  className={`bt-barber-card ${isSelected || plan.featured ? 'bt-barber-card-selected' : ''}`}
                >
                  <div className="bt-row" style={{ justifyContent: 'space-between' }}>
                    <strong style={{ fontSize: '1.05rem' }}>{plan.name}</strong>
                    {plan.featured ? (
                      <Badge tone="success">{isEs ? 'Más popular' : 'Most popular'}</Badge>
                    ) : null}
                  </div>
                  <div className="bt-kpi-value" style={{ fontSize: '1.45rem' }}>
                    {formatMoney({ amount: plan.priceMinor, currency: plan.currency }, locale)}{' '}
                    <span className="bt-tagline" style={{ fontWeight: 500 }}>
                      / {isEs ? 'mes' : 'mo'}
                    </span>
                  </div>
                  <ul
                    style={{
                      margin: 0,
                      paddingLeft: '18px',
                      fontSize: '0.88rem',
                      color: 'var(--bt-muted)',
                    }}
                  >
                    {plan.perks.map((perk) => (
                      <li key={perk} style={{ marginBottom: '4px' }}>
                        {perk}
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    className={isSelected ? 'bt-btn bt-btn-primary' : 'bt-btn'}
                    style={{ marginTop: 'auto' }}
                    onClick={() => setSelectedVipPlanId(plan.id)}
                  >
                    {isSelected
                      ? isEs
                        ? 'Membresía elegida ✓'
                        : 'Plan selected ✓'
                      : isEs
                        ? 'Suscribirme al Club'
                        : 'Join VIP Club'}
                  </button>
                </article>
              );
            })}
          </div>

          {selectedVipPlanId ? (
            <p
              role="status"
              className="bt-tagline"
              style={{ color: 'var(--bt-success)', fontWeight: 600, margin: 0 }}
            >
              {isEs
                ? 'Tu membresía VIP quedó seleccionada para activarse en recepción o en tu próxima cita.'
                : 'Your VIP plan is selected and ready to activate at checkout.'}
            </p>
          ) : null}
        </section>
      </div>
    </div>
  );
}
