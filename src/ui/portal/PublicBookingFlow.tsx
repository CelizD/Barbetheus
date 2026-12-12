'use client';

import { useEffect, useRef, useState } from 'react';
import { formatMoney, type Locale } from '@/shared/i18n/messages';
import type { CurrencyCode } from '@/shared/kernel/money';
import { Badge } from '@/ui/components/Badge';
import { BrandMark, CalendarIcon, CheckIcon } from '@/ui/components/Icons';
import {
  DEFAULT_DEPOSIT_POLICY,
  calculateDepositQuote,
  type DepositPolicy,
} from '@/modules/booking/domain/deposits';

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

export interface PortalSlot {
  readonly resourceId: string;
  readonly resourceName: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly slotToken: string;
}

export interface PublicBookingFlowProps {
  /** Tenant slug used to call the public booking API. */
  readonly slug: string;
  readonly fetchImpl?: typeof fetch;
  readonly displayName: string;
  readonly tagline: string;
  readonly bookingPolicyText: string;
  readonly branches: readonly PortalBranchOption[];
  readonly services: readonly PortalServiceOption[];
  readonly locale?: Locale;
  readonly depositPolicy?: DepositPolicy;
}

type BookingStep = 'branch' | 'service' | 'time' | 'details' | 'review' | 'confirmed';

const STEP_LABELS: Record<
  Locale,
  readonly { readonly key: BookingStep; readonly label: string }[]
> = {
  es: [
    { key: 'branch', label: '1. Sucursal' },
    { key: 'service', label: '2. Servicio' },
    { key: 'time', label: '3. Fecha y hora' },
    { key: 'details', label: '4. Datos y consentimiento' },
    { key: 'review', label: '5. Revisión y confirmación' },
  ],
  en: [
    { key: 'branch', label: '1. Branch' },
    { key: 'service', label: '2. Service' },
    { key: 'time', label: '3. Date & time' },
    { key: 'details', label: '4. Details & consent' },
    { key: 'review', label: '5. Review & confirm' },
  ],
};

/**
 * Accessible public reservation wizard (UI_UX_DESIGN_SYSTEM.md §5 & §8, WCAG 2.2 AA).
 * Never stores PII in URLs and clearly states availability is confirmed only by the server.
 */
export function PublicBookingFlow({
  slug,
  fetchImpl,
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
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [selectedDate, setSelectedDate] = useState('');
  const [slots, setSlots] = useState<readonly PortalSlot[]>([]);
  const [slotsState, setSlotsState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [selectedSlot, setSelectedSlot] = useState<PortalSlot | null>(null);
  const [barberFilter, setBarberFilter] = useState<string>('any');
  const [submitting, setSubmitting] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [confirmedBooking, setConfirmedBooking] = useState<{
    readonly appointmentId: string;
    readonly startAt: string;
  } | null>(null);
  // One idempotency key per booking attempt: retries after network errors never double-book.
  const idempotencyKeyRef = useRef<string>('');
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
  const branchTimeZone = selectedBranch?.timeZone ?? 'UTC';
  const todayInBranch = new Intl.DateTimeFormat('en-CA', { timeZone: branchTimeZone }).format(
    new Date(),
  );
  const formatSlotTime = (iso: string) =>
    new Intl.DateTimeFormat(isEs ? 'es-MX' : 'en-US', {
      timeZone: branchTimeZone,
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  const formatSlotDay = (iso: string) =>
    new Intl.DateTimeFormat(isEs ? 'es-MX' : 'en-US', {
      timeZone: branchTimeZone,
      dateStyle: 'full',
      timeStyle: 'short',
    }).format(new Date(iso));

  useEffect(() => {
    if (step !== 'time' || !selectedBranchId || !selectedServiceId || !selectedDate) return;
    let cancelled = false;
    setSlotsState('loading');
    const query = new URLSearchParams({
      branchId: selectedBranchId,
      serviceId: selectedServiceId,
      date: selectedDate,
    });
    (fetchImpl ?? fetch)(`/api/v1/public/${slug}/availability?${query.toString()}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as { data: readonly PortalSlot[] };
        if (!cancelled) {
          setSlots(json.data);
          setSlotsState('idle');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSlots([]);
          setSlotsState('error');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [step, selectedBranchId, selectedServiceId, selectedDate, slug, fetchImpl]);

  const barberOptions = [...new Map(slots.map((s) => [s.resourceId, s.resourceName])).entries()];
  const visibleSlots = slots.filter((s) => barberFilter === 'any' || s.resourceId === barberFilter);
  // "Any barber": show one slot per start time (the first barber who is free).
  const dedupedSlots =
    barberFilter === 'any'
      ? [...new Map(visibleSlots.map((s) => [s.startAt, s])).values()]
      : visibleSlots;

  async function submitBooking() {
    if (!selectedSlot || submitting) return;
    setSubmitting(true);
    setBookingError(null);
    if (!idempotencyKeyRef.current) idempotencyKeyRef.current = crypto.randomUUID();
    try {
      const res = await (fetchImpl ?? fetch)(`/api/v1/public/${slug}/appointments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKeyRef.current,
        },
        body: JSON.stringify({
          slotToken: selectedSlot.slotToken,
          customerName: customerName.trim(),
          ...(customerEmail.trim() ? { email: customerEmail.trim() } : {}),
          ...(customerPhone.trim() ? { phone: customerPhone.trim() } : {}),
          transactionalConsent,
          marketingConsent,
        }),
      });
      const json = (await res.json()) as {
        data?: { appointmentId: string; startAt: string };
        error?: { code?: string };
      };
      if (res.ok && json.data) {
        setConfirmedBooking({
          appointmentId: json.data.appointmentId,
          startAt: json.data.startAt,
        });
        setStep('confirmed');
        return;
      }
      const code = json.error?.code;
      if (code === 'SLOT_UNAVAILABLE' || res.status === 409) {
        idempotencyKeyRef.current = '';
        setSelectedSlot(null);
        setBookingError(
          isEs
            ? 'Ese horario ya no está disponible. Elige otro, por favor.'
            : 'That time is no longer available. Please pick another.',
        );
        setStep('time');
      } else if (res.status === 429) {
        setBookingError(
          isEs
            ? 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'
            : 'Too many attempts. Please wait a few minutes and try again.',
        );
      } else {
        setBookingError(
          isEs
            ? 'No pudimos confirmar tu cita. Revisa tus datos e inténtalo de nuevo.'
            : 'We could not confirm your booking. Check your details and try again.',
        );
      }
    } catch {
      setBookingError(
        isEs
          ? 'Sin conexión. Tu reservación no se envió; inténtalo de nuevo.'
          : 'Network error. Your booking was not sent; please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  const handleContinueFromDetails = () => {
    if (customerName.trim().length < 2) {
      setValidationError(
        isEs ? 'Ingresa tu nombre completo para continuar.' : 'Enter your full name to continue.',
      );
      return;
    }
    if (!customerEmail.trim().includes('@') && customerPhone.trim().length < 8) {
      setValidationError(
        isEs
          ? 'Ingresa un correo o un teléfono (con lada, ej. +5215512345678) para confirmar.'
          : 'Enter an email or a phone number (e.g. +5215512345678) to confirm.',
      );
      return;
    }
    if (!transactionalConsent) {
      setValidationError(
        isEs
          ? 'Debes aceptar las confirmaciones de esta cita para continuar.'
          : 'You must accept booking confirmations to continue.',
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
          <Badge tone="success">{isEs ? 'Reservación en línea 24/7' : '24/7 Online booking'}</Badge>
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
                        setSelectedSlot(null);
                        setSelectedDate((d) => d || todayInBranch);
                        setBarberFilter('any');
                        setStep('time');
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

            {step === 'time' ? (
              <section aria-labelledby="step-time-title" className="bt-stack">
                <div className="bt-row" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <h2 id="step-time-title" className="bt-page-title">
                      {isEs ? 'Elige fecha y hora' : 'Choose a date and time'}
                    </h2>
                    <p className="bt-section-desc" style={{ marginBottom: 0 }}>
                      {selectedService?.name} · {branchTimeZone}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="bt-btn bt-btn-ghost"
                    onClick={() => setStep('service')}
                  >
                    {isEs ? 'Cambiar servicio' : 'Change service'}
                  </button>
                </div>

                {bookingError ? (
                  <div role="alert" className="bt-alert">
                    {bookingError}
                  </div>
                ) : null}

                <div className="bt-card bt-stack">
                  <div className="bt-field">
                    <label htmlFor="bt-date" className="bt-label">
                      {isEs ? 'Fecha' : 'Date'}
                    </label>
                    <input
                      id="bt-date"
                      type="date"
                      className="bt-input"
                      min={todayInBranch}
                      value={selectedDate}
                      onChange={(e) => {
                        setSelectedDate(e.target.value);
                        setSelectedSlot(null);
                      }}
                    />
                  </div>
                  <div className="bt-field">
                    <label htmlFor="bt-barber" className="bt-label">
                      {isEs ? 'Barbero' : 'Barber'}
                    </label>
                    <select
                      id="bt-barber"
                      className="bt-input"
                      value={barberFilter}
                      onChange={(e) => {
                        setBarberFilter(e.target.value);
                        setSelectedSlot(null);
                      }}
                    >
                      <option value="any">
                        {isEs ? 'Cualquiera disponible' : 'Any available'}
                      </option>
                      {barberOptions.map(([id, name]) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div aria-live="polite">
                  {slotsState === 'loading' ? (
                    <p className="bt-tagline">{isEs ? 'Buscando horarios…' : 'Finding times…'}</p>
                  ) : null}
                  {slotsState === 'error' ? (
                    <p role="alert" className="bt-alert">
                      {isEs
                        ? 'No pudimos cargar los horarios. Inténtalo de nuevo.'
                        : 'We could not load times. Please try again.'}
                    </p>
                  ) : null}
                  {slotsState === 'idle' && dedupedSlots.length === 0 ? (
                    <p className="bt-tagline">
                      {isEs
                        ? 'No hay horarios disponibles ese día. Prueba otra fecha.'
                        : 'No times available that day. Try another date.'}
                    </p>
                  ) : null}
                </div>

                <ul className="bt-row" style={{ flexWrap: 'wrap', listStyle: 'none', padding: 0 }}>
                  {dedupedSlots.map((slot) => {
                    const isSelected = selectedSlot?.slotToken === slot.slotToken;
                    return (
                      <li key={`${slot.resourceId}-${slot.startAt}`}>
                        <button
                          type="button"
                          aria-pressed={isSelected}
                          className={isSelected ? 'bt-btn bt-btn-primary' : 'bt-btn'}
                          onClick={() => {
                            setSelectedSlot(slot);
                            setBookingError(null);
                          }}
                        >
                          {formatSlotTime(slot.startAt)}
                          {barberFilter === 'any' ? '' : ` · ${slot.resourceName}`}
                        </button>
                      </li>
                    );
                  })}
                </ul>

                <button
                  type="button"
                  className="bt-btn bt-btn-primary"
                  disabled={!selectedSlot}
                  onClick={() => setStep('details')}
                >
                  {isEs ? 'Continuar' : 'Continue'}
                </button>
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
                    onClick={() => setStep('time')}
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

                  <div className="bt-field">
                    <label htmlFor="bt-customer-phone" className="bt-label">
                      {isEs
                        ? 'Teléfono (con lada, opcional si das correo)'
                        : 'Phone (with country code, optional if email given)'}
                    </label>
                    <input
                      id="bt-customer-phone"
                      name="customerPhone"
                      type="tel"
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="+5215512345678"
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
                  {selectedSlot ? (
                    <div className="bt-summary-row">
                      <span className="bt-tagline" style={{ margin: 0 }}>
                        {isEs ? 'Fecha y hora' : 'Date & time'}
                      </span>
                      <strong>
                        {formatSlotDay(selectedSlot.startAt)} · {selectedSlot.resourceName}
                      </strong>
                    </div>
                  ) : null}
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
                  {bookingError ? (
                    <div role="alert" className="bt-alert">
                      {bookingError}
                    </div>
                  ) : null}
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
                      disabled={submitting}
                      onClick={() => void submitBooking()}
                    >
                      {submitting
                        ? isEs
                          ? 'Confirmando…'
                          : 'Confirming…'
                        : isEs
                          ? 'Solicitar confirmación'
                          : 'Request confirmation'}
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
                      {isEs ? '¡Cita confirmada!' : 'Booking confirmed!'}
                    </h2>
                    <p className="bt-tagline" style={{ margin: 0 }}>
                      {selectedBranch?.name} · {selectedService?.name}
                      {confirmedBooking ? ` · ${formatSlotDay(confirmedBooking.startAt)}` : ''}
                    </p>
                    {confirmedBooking ? (
                      <p className="bt-citation" style={{ margin: 0 }}>
                        {isEs ? 'Folio' : 'Reference'}: {confirmedBooking.appointmentId}
                      </p>
                    ) : null}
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
                {selectedSlot?.resourceName ?? (isEs ? 'Cualquiera disponible' : 'Any available')}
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
      </div>
    </div>
  );
}
