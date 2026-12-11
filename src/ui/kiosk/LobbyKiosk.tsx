'use client';

import { useState } from 'react';
import { estimateKioskWaitMinutes } from '@/modules/finance/domain/analytics-series';
import { formatMinorMoney } from '@/ui/admin/api-client';
import { Badge } from '@/ui/components/Badge';
import { BrandMark, CheckIcon, ScissorsIcon } from '@/ui/components/Icons';

const KIOSK_SERVICES = [
  { id: 'ks-1', name: 'Corte Clásico + Navaja', durationMin: 45, priceMinor: 35_000 },
  { id: 'ks-2', name: 'Skin Fade / Degradado', durationMin: 45, priceMinor: 38_000 },
  { id: 'ks-3', name: 'Perfilado de Barba + Toalla', durationMin: 30, priceMinor: 25_000 },
  { id: 'ks-4', name: 'Ritual Completo (Corte + Barba)', durationMin: 75, priceMinor: 55_000 },
] as const;

const KIOSK_BARBERS = [
  'Cualquier barbero disponible',
  'Mateo R.',
  'Carlos V.',
  'Sofía G.',
] as const;

export interface LobbyKioskProps {
  readonly slug: string;
  readonly shopName?: string;
  readonly initialLocale?: 'es' | 'en';
}

export function LobbyKiosk({
  slug,
  shopName = 'Barbería Roma Clásica',
  initialLocale = 'es',
}: LobbyKioskProps) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const isEs = locale === 'es';
  const [mode, setMode] = useState<'home' | 'checkin' | 'walkin' | 'ticket'>('home');
  const [checkInQuery, setCheckInQuery] = useState('');
  const [selectedServiceId, setSelectedServiceId] = useState<string>(KIOSK_SERVICES[0].id);
  const [selectedBarber, setSelectedBarber] = useState<string>(KIOSK_BARBERS[0]);
  const [guestName, setGuestName] = useState('');
  const [ticketCode, setTicketCode] = useState('');
  const [ticketDetail, setTicketDetail] = useState('');
  const [queueCount, setQueueCount] = useState(2);

  const waitMinutes = estimateKioskWaitMinutes(queueCount, 3);

  function resetKiosk() {
    setMode('home');
    setCheckInQuery('');
    setGuestName('');
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bt-background)' }}>
      <header className="bt-topbar">
        <div className="bt-topbar-inner">
          <div className="bt-brand-wrap">
            <BrandMark />
            <div>
              <span className="bt-brand">{shopName}</span>
              <span className="bt-tagline" style={{ marginLeft: '10px' }}>
                {isEs ? 'Kiosko de autoservicio' : 'Self-service kiosk'} · /{slug}
              </span>
            </div>
          </div>
          <div className="bt-row">
            <Badge tone="success">
              {isEs ? `Espera estimada: ${waitMinutes} min` : `Est. wait: ${waitMinutes} min`}
            </Badge>
            <button
              type="button"
              className="bt-btn bt-btn-ghost"
              onClick={() => setLocale(isEs ? 'en' : 'es')}
            >
              {isEs ? 'EN' : 'ES'}
            </button>
          </div>
        </div>
      </header>

      <main id="main-content" className="bt-shell" style={{ maxWidth: '820px' }}>
        {mode === 'home' ? (
          <section
            className="bt-stack"
            style={{ gap: '24px', textAlign: 'center', paddingTop: '24px' }}
          >
            <div>
              <h1 className="bt-hero-heading" style={{ fontSize: '2.35rem', marginBottom: '12px' }}>
                {isEs
                  ? 'Bienvenido. ¿Cómo podemos atenderte hoy?'
                  : 'Welcome. How can we help you today?'}
              </h1>
              <p className="bt-tagline" style={{ fontSize: '1rem' }}>
                {isEs
                  ? 'Toca una opción para registrar tu llegada o tomar un turno inmediato.'
                  : 'Tap an option to check in for your appointment or join the live walk-in queue.'}
              </p>
            </div>

            <div className="bt-grid-2" style={{ gap: '20px' }}>
              <button
                type="button"
                className="bt-feature-card"
                style={{ textAlign: 'left', cursor: 'pointer', minHeight: '180px' }}
                onClick={() => setMode('checkin')}
              >
                <span className="bt-icon-box">
                  <CheckIcon />
                </span>
                <h2 className="bt-section-title">
                  {isEs ? 'Ya tengo cita (Check-in)' : 'I have an appointment'}
                </h2>
                <p className="bt-tagline">
                  {isEs
                    ? 'Confirma tu llegada con tu teléfono o código de reserva para avisar a tu barbero.'
                    : 'Confirm arrival with your phone or booking code to notify your barber.'}
                </p>
              </button>

              <button
                type="button"
                className="bt-feature-card"
                style={{ textAlign: 'left', cursor: 'pointer', minHeight: '180px' }}
                onClick={() => setMode('walkin')}
              >
                <span className="bt-icon-box">
                  <ScissorsIcon />
                </span>
                <h2 className="bt-section-title">
                  {isEs ? 'Vengo sin cita (Walk-in)' : 'Walk-in (join queue)'}
                </h2>
                <p className="bt-tagline">
                  {isEs
                    ? `Elige tu servicio y obtén tu turno en sala. Espera estimada: ${waitMinutes} min.`
                    : `Pick your service and get a live lobby ticket. Estimated wait: ${waitMinutes} min.`}
                </p>
              </button>
            </div>
          </section>
        ) : null}

        {mode === 'checkin' ? (
          <section className="bt-auth-card bt-stack" style={{ marginTop: '24px' }}>
            <h1 className="bt-page-title">
              {isEs ? 'Check-in rápido de cita' : 'Quick appointment check-in'}
            </h1>
            <form
              className="bt-stack"
              onSubmit={(e) => {
                e.preventDefault();
                if (!checkInQuery.trim()) return;
                setTicketCode('CHK-104');
                setTicketDetail(
                  isEs
                    ? `Llegada confirmada para ${checkInQuery.trim()}. Tu barbero ya recibió el aviso.`
                    : `Arrival confirmed for ${checkInQuery.trim()}. Your barber has been notified.`,
                );
                setMode('ticket');
              }}
            >
              <label className="bt-field">
                <span className="bt-label">
                  {isEs
                    ? 'Tu nombre, teléfono o código de reserva'
                    : 'Your name, phone, or booking code'}
                </span>
                <input
                  className="bt-input"
                  value={checkInQuery}
                  onChange={(e) => setCheckInQuery(e.target.value)}
                  placeholder={
                    isEs ? 'Ej. Diego Morales o +52 55...' : 'e.g. Diego Morales or phone'
                  }
                  required
                />
              </label>
              <div className="bt-row">
                <button type="submit" className="bt-btn bt-btn-primary">
                  {isEs ? 'Confirmar llegada' : 'Confirm arrival'}
                </button>
                <button type="button" className="bt-btn" onClick={resetKiosk}>
                  {isEs ? 'Volver' : 'Back'}
                </button>
              </div>
            </form>
          </section>
        ) : null}

        {mode === 'walkin' ? (
          <section className="bt-auth-card bt-stack" style={{ marginTop: '24px' }}>
            <h1 className="bt-page-title">{isEs ? 'Tomar turno Walk-in' : 'Join Walk-in Queue'}</h1>
            <form
              className="bt-stack"
              onSubmit={(e) => {
                e.preventDefault();
                if (!guestName.trim()) return;
                const svc =
                  KIOSK_SERVICES.find((s) => s.id === selectedServiceId) ?? KIOSK_SERVICES[0];
                const nextNum = 14 + queueCount;
                setQueueCount((q) => q + 1);
                setTicketCode(`W-0${nextNum}`);
                setTicketDetail(
                  isEs
                    ? `${guestName.trim()} · ${svc.name} con ${selectedBarber}. Espera aproximada: ${waitMinutes} min.`
                    : `${guestName.trim()} · ${svc.name} with ${selectedBarber}. Est. wait: ${waitMinutes} min.`,
                );
                setMode('ticket');
              }}
            >
              <label className="bt-field">
                <span className="bt-label">{isEs ? 'Elige tu servicio' : 'Choose service'}</span>
                <select
                  className="bt-select"
                  value={selectedServiceId}
                  onChange={(e) => setSelectedServiceId(e.target.value)}
                >
                  {KIOSK_SERVICES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.durationMin} min ·{' '}
                      {formatMinorMoney(s.priceMinor, 'MXN', locale)})
                    </option>
                  ))}
                </select>
              </label>
              <label className="bt-field">
                <span className="bt-label">{isEs ? 'Barbero preferido' : 'Preferred barber'}</span>
                <select
                  className="bt-select"
                  value={selectedBarber}
                  onChange={(e) => setSelectedBarber(e.target.value)}
                >
                  {KIOSK_BARBERS.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </label>
              <label className="bt-field">
                <span className="bt-label">{isEs ? 'Tu nombre' : 'Your name'}</span>
                <input
                  className="bt-input"
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  placeholder={isEs ? 'Ej. Fernando Castro' : 'e.g. Fernando Castro'}
                  required
                />
              </label>
              <div className="bt-row">
                <button type="submit" className="bt-btn bt-btn-primary">
                  {isEs ? 'Obtener mi turno' : 'Get my ticket'}
                </button>
                <button type="button" className="bt-btn" onClick={resetKiosk}>
                  {isEs ? 'Volver' : 'Back'}
                </button>
              </div>
            </form>
          </section>
        ) : null}

        {mode === 'ticket' ? (
          <section
            className="bt-auth-card bt-stack"
            style={{ marginTop: '24px', textAlign: 'center' }}
            aria-live="polite"
          >
            <Badge tone="success">{isEs ? 'Registro completado' : 'Checked in'}</Badge>
            <h1 className="bt-hero-heading" style={{ fontSize: '3rem', margin: '8px 0' }}>
              {ticketCode}
            </h1>
            <p className="bt-tagline" style={{ fontSize: '1.05rem', color: 'var(--bt-ink-950)' }}>
              {ticketDetail}
            </p>
            <div style={{ marginTop: '12px' }}>
              <button type="button" className="bt-btn bt-btn-primary" onClick={resetKiosk}>
                {isEs ? 'Listo · Nuevo cliente' : 'Done · Next guest'}
              </button>
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
}
