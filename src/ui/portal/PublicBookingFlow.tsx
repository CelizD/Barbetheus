'use client';

import { useState } from 'react';
import { formatMoney, type Locale } from '@/shared/i18n/messages';
import type { CurrencyCode } from '@/shared/kernel/money';
import { Badge } from '@/ui/components/Badge';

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
  readonly displayName: string;
  readonly tagline: string;
  readonly bookingPolicyText: string;
  readonly branches: readonly PortalBranchOption[];
  readonly services: readonly PortalServiceOption[];
  readonly locale?: Locale;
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
  displayName,
  tagline,
  bookingPolicyText,
  branches,
  services,
  locale = 'es',
}: PublicBookingFlowProps) {
  const [step, setStep] = useState<BookingStep>('branch');
  const [selectedBranchId, setSelectedBranchId] = useState<string>(branches[0]?.id ?? '');
  const [selectedServiceId, setSelectedServiceId] = useState<string>('');
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [transactionalConsent, setTransactionalConsent] = useState(true);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const selectedBranch = branches.find((b) => b.id === selectedBranchId) ?? null;
  const branchServices = services.filter((s) => s.branchIds.includes(selectedBranchId));
  const selectedService = branchServices.find((s) => s.id === selectedServiceId) ?? null;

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
    <div className="bt-shell">
      <header className="bt-header">
        <div>
          <h1 className="bt-brand">{displayName}</h1>
          {tagline ? <p className="bt-tagline">{tagline}</p> : null}
        </div>
        <Badge tone="neutral">{isEs ? 'Reservación en línea' : 'Online booking'}</Badge>
      </header>

      <nav aria-label={isEs ? 'Pasos de reservación' : 'Booking steps'} className="bt-section">
        <ol
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 'var(--bt-space-2)',
            listStyle: 'none',
            padding: 0,
            margin: 0,
          }}
        >
          {steps.map((item) => (
            <li
              key={item.key}
              aria-current={step === item.key ? 'step' : undefined}
              className="bt-badge"
              data-tone={step === item.key ? 'success' : 'neutral'}
            >
              {item.label}
            </li>
          ))}
        </ol>
      </nav>

      <main id="main-content" className="bt-section">
        {step === 'branch' ? (
          <section aria-labelledby="step-branch-title">
            <h2 id="step-branch-title" className="bt-section-title">
              {isEs ? 'Elige una sucursal' : 'Choose a branch'}
            </h2>
            <div className="bt-grid">
              {branches.map((branch) => (
                <button
                  key={branch.id}
                  type="button"
                  className="bt-card"
                  style={{
                    textAlign: 'left',
                    minHeight: 'var(--bt-touch-min)',
                    cursor: 'pointer',
                  }}
                  onClick={() => {
                    setSelectedBranchId(branch.id);
                    setSelectedServiceId('');
                    setStep('service');
                  }}
                >
                  <span className="bt-card-value">{branch.name}</span>
                  <span className="bt-tagline" style={{ display: 'block' }}>
                    {branch.timeZone} · {branch.currency}
                  </span>
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {step === 'service' ? (
          <section aria-labelledby="step-service-title">
            <h2 id="step-service-title" className="bt-section-title">
              {isEs ? 'Elige un servicio' : 'Choose a service'}
            </h2>
            <div className="bt-grid">
              {branchServices.map((service) => (
                <button
                  key={service.id}
                  type="button"
                  className="bt-card"
                  style={{
                    textAlign: 'left',
                    minHeight: 'var(--bt-touch-min)',
                    cursor: 'pointer',
                  }}
                  onClick={() => {
                    setSelectedServiceId(service.id);
                    setStep('details');
                  }}
                >
                  <span className="bt-card-value">{service.name}</span>
                  <span className="bt-tagline" style={{ display: 'block' }}>
                    {service.durationMinutes} min ·{' '}
                    {formatMoney(
                      { amount: service.priceMinor, currency: service.currency },
                      locale,
                    )}
                  </span>
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {step === 'details' ? (
          <section aria-labelledby="step-details-title">
            <h2 id="step-details-title" className="bt-section-title">
              {isEs ? 'Tus datos y consentimiento' : 'Your details & consent'}
            </h2>
            {validationError ? (
              <div
                role="alert"
                className="bt-status-box"
                style={{ marginBottom: 'var(--bt-space-4)' }}
              >
                <span>{validationError}</span>
              </div>
            ) : null}
            <div
              className="bt-card"
              style={{ display: 'grid', gap: 'var(--bt-space-4)', maxWidth: 520 }}
            >
              <div>
                <label
                  htmlFor="bt-customer-name"
                  className="bt-card-label"
                  style={{ display: 'block' }}
                >
                  {isEs ? 'Nombre completo *' : 'Full name *'}
                </label>
                <input
                  id="bt-customer-name"
                  name="customerName"
                  type="text"
                  required
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  style={{ width: '100%', minHeight: 'var(--bt-touch-min)', padding: '8px 12px' }}
                />
              </div>

              <div>
                <label
                  htmlFor="bt-customer-email"
                  className="bt-card-label"
                  style={{ display: 'block' }}
                >
                  {isEs ? 'Correo electrónico' : 'Email address'}
                </label>
                <input
                  id="bt-customer-email"
                  name="customerEmail"
                  type="email"
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                  style={{ width: '100%', minHeight: 'var(--bt-touch-min)', padding: '8px 12px' }}
                />
              </div>

              <label style={{ display: 'flex', gap: 'var(--bt-space-2)', alignItems: 'center' }}>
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

              <label style={{ display: 'flex', gap: 'var(--bt-space-2)', alignItems: 'center' }}>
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

              <button
                type="button"
                className="bt-badge"
                data-tone="success"
                style={{
                  minHeight: 'var(--bt-touch-min)',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
                onClick={handleContinueFromDetails}
              >
                {isEs ? 'Revisar reservación' : 'Review booking'}
              </button>
            </div>
          </section>
        ) : null}

        {step === 'review' && selectedBranch && selectedService ? (
          <section aria-labelledby="step-review-title">
            <h2 id="step-review-title" className="bt-section-title">
              {isEs ? 'Revisión antes de confirmar' : 'Review before confirming'}
            </h2>
            <div
              className="bt-card"
              style={{ display: 'grid', gap: 'var(--bt-space-3)', maxWidth: 520 }}
            >
              <p className="bt-card-value">{selectedBranch.name}</p>
              <p className="bt-tagline">
                {selectedService.name} · {selectedService.durationMinutes} min ·{' '}
                {formatMoney(
                  { amount: selectedService.priceMinor, currency: selectedService.currency },
                  locale,
                )}
              </p>
              <p className="bt-tagline">{bookingPolicyText}</p>
              <p className="bt-tagline">
                {isEs
                  ? 'La disponibilidad solo queda confirmada tras respuesta del servidor.'
                  : 'Availability is confirmed only upon server verification.'}
              </p>
              <button
                type="button"
                className="bt-badge"
                data-tone="success"
                style={{
                  minHeight: 'var(--bt-touch-min)',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
                onClick={() => setStep('confirmed')}
              >
                {isEs ? 'Solicitar confirmación' : 'Request confirmation'}
              </button>
            </div>
          </section>
        ) : null}

        {step === 'confirmed' ? (
          <section role="status" aria-live="polite" className="bt-status-box">
            <div>
              <h2 className="bt-section-title">
                {isEs
                  ? 'Solicitud preparada para confirmación del servidor'
                  : 'Booking request ready'}
              </h2>
              <p className="bt-tagline">
                {selectedBranch?.name} · {selectedService?.name}
              </p>
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
}
