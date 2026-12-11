'use client';

import { useState } from 'react';
import { Badge } from '@/ui/components/Badge';
import { BellIcon, BrandMark, CalendarIcon, CashIcon, UsersIcon } from '@/ui/components/Icons';
import { formatMinorMoney } from '@/ui/admin/api-client';
import { MobileBottomNav } from '@/ui/components/MobileBottomNav';

interface DeskArrival {
  readonly id: string;
  readonly timeLabel: string;
  readonly clientName: string;
  readonly serviceName: string;
  readonly barberName: string;
  readonly priceMinor: number;
  readonly source: 'Web' | 'Walk-in';
  readonly status: 'scheduled' | 'checked_in' | 'paid';
}

interface DeskWaitlist {
  readonly id: string;
  readonly clientName: string;
  readonly serviceName: string;
  readonly windowLabel: string;
  readonly offered: boolean;
}

const INITIAL_ARRIVALS: readonly DeskArrival[] = [
  {
    id: 'arr-1',
    timeLabel: '10:00',
    clientName: 'Diego Morales',
    serviceName: 'Corte Clásico + Navaja',
    barberName: 'Mateo R.',
    priceMinor: 35_000,
    source: 'Web',
    status: 'scheduled',
  },
  {
    id: 'arr-2',
    timeLabel: '11:00',
    clientName: 'Alejandro Silva',
    serviceName: 'Perfilado de Barba + Toalla',
    barberName: 'Carlos V.',
    priceMinor: 25_000,
    source: 'Web',
    status: 'checked_in',
  },
  {
    id: 'arr-3',
    timeLabel: '11:30',
    clientName: 'Ricardo Mendoza',
    serviceName: 'Skin Fade / Degradado',
    barberName: 'Sofía G.',
    priceMinor: 38_000,
    source: 'Walk-in',
    status: 'checked_in',
  },
];

const INITIAL_DESK_WAITLIST: readonly DeskWaitlist[] = [
  {
    id: 'dwl-1',
    clientName: 'Andrés Castellanos',
    serviceName: 'Skin Fade / Degradado',
    windowLabel: 'Hoy · 16:00 – 18:00',
    offered: false,
  },
  {
    id: 'dwl-2',
    clientName: 'Jorge Herrera',
    serviceName: 'Ritual Completo',
    windowLabel: 'Hoy · 17:30 – 19:00',
    offered: false,
  },
];

const WALKIN_SERVICES = [
  { name: 'Corte Clásico + Navaja', priceMinor: 35_000 },
  { name: 'Skin Fade / Degradado', priceMinor: 38_000 },
  { name: 'Perfilado de Barba + Toalla', priceMinor: 25_000 },
  { name: 'Ritual Completo (Corte + Barba)', priceMinor: 55_000 },
] as const;

export interface ReceptionDeskProps {
  readonly initialLocale?: 'es' | 'en';
}

export function ReceptionDesk({ initialLocale = 'es' }: ReceptionDeskProps) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const [arrivals, setArrivals] = useState<readonly DeskArrival[]>(INITIAL_ARRIVALS);
  const [waitlist, setWaitlist] = useState<readonly DeskWaitlist[]>(INITIAL_DESK_WAITLIST);
  const [walkInClient, setWalkInClient] = useState('');
  const [walkInBarber, setWalkInBarber] = useState('Mateo R.');
  const [walkInService, setWalkInService] = useState<string>(WALKIN_SERVICES[0].name);
  const [feedback, setFeedback] = useState<string | null>(null);

  const isEs = locale === 'es';
  const collectedMinor = arrivals
    .filter((a) => a.status === 'paid')
    .reduce((sum, a) => sum + a.priceMinor, 0);

  function handleWalkInSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!walkInClient.trim()) return;
    const svc = WALKIN_SERVICES.find((s) => s.name === walkInService) ?? WALKIN_SERVICES[0];
    const nowLabel = '12:15';
    setArrivals((prev) => [
      {
        id: `arr-${Date.now()}`,
        timeLabel: nowLabel,
        clientName: walkInClient.trim(),
        serviceName: svc.name,
        barberName: walkInBarber,
        priceMinor: svc.priceMinor,
        source: 'Walk-in',
        status: 'checked_in',
      },
      ...prev,
    ]);
    setFeedback(
      isEs
        ? `Walk-in registrado para ${walkInClient.trim()} con ${walkInBarber}.`
        : `Walk-in registered for ${walkInClient.trim()} with ${walkInBarber}.`,
    );
    setWalkInClient('');
  }

  return (
    <div className="bt-admin-layout">
      <aside className="bt-sidebar" aria-label={isEs ? 'Mostrador de recepción' : 'Reception desk'}>
        <div>
          <div className="bt-brand-wrap" style={{ padding: '0 10px' }}>
            <BrandMark width={22} height={22} />
            <p className="bt-sidebar-brand" style={{ padding: 0 }}>
              BARBETHEUS
            </p>
          </div>
          <p className="bt-sidebar-sub">{isEs ? 'Mostrador de recepción' : 'Front desk'}</p>
        </div>

        <div
          className="bt-role-switch"
          role="navigation"
          aria-label={isEs ? 'Cambiar vista por rol' : 'Switch role view'}
        >
          <a href="/admin" className="bt-role-pill">
            {isEs ? 'Dueño' : 'Owner'}
          </a>
          <a href="/reception" className="bt-role-pill" aria-current="page">
            {isEs ? 'Recepción' : 'Desk'}
          </a>
          <a href="/barber" className="bt-role-pill">
            {isEs ? 'Barbero' : 'Barber'}
          </a>
        </div>

        <div className="bt-card" style={{ padding: '14px', fontSize: '0.84rem' }}>
          <strong>{isEs ? 'Permisos de recepción' : 'Desk permissions'}</strong>
          <p className="bt-panel-subtitle" style={{ margin: '6px 0 0', fontSize: '0.8rem' }}>
            {isEs
              ? 'Check-in, walk-ins, lista de espera y cobro rápido. Sin acceso a comisiones ni finanzas globales.'
              : 'Check-in, walk-ins, waitlist, and fast checkout. No access to owner reports or commissions.'}
          </p>
        </div>
      </aside>

      <div className="bt-admin-main">
        <header className="bt-context-bar">
          <div className="bt-context-group">
            <Badge tone="success">
              {isEs ? 'Recepción activa · Sucursal Roma Norte' : 'Front desk active · Roma Norte'}
            </Badge>
          </div>
          <div className="bt-context-group">
            <button
              type="button"
              className="bt-btn"
              onClick={() => setLocale((prev) => (prev === 'es' ? 'en' : 'es'))}
            >
              {locale === 'es' ? 'EN' : 'ES'}
            </button>
          </div>
        </header>

        <main id="main-content" className="bt-admin-content bt-stack">
          <div className="bt-panel-header">
            <div>
              <h1 className="bt-panel-title">
                {isEs ? 'Mostrador de recepción' : 'Reception front desk'}
              </h1>
              <p className="bt-panel-subtitle">
                {isEs
                  ? 'Recibe clientes, registra walk-ins en segundos, gestiona la lista de espera y cobra al terminar.'
                  : 'Check in clients, register walk-ins in seconds, manage the waitlist, and collect payments.'}
              </p>
            </div>
          </div>

          {feedback && (
            <div role="status" className="bt-status-box">
              <Badge tone="success">OK</Badge>
              <span>{feedback}</span>
            </div>
          )}

          <div className="bt-kpi-grid">
            <article className="bt-kpi-card">
              <div className="bt-kpi-top">
                <span>{isEs ? 'Llegadas de hoy' : 'Today arrivals'}</span>
                <CalendarIcon width={16} height={16} />
              </div>
              <p className="bt-kpi-value">{arrivals.length}</p>
              <span className="bt-kpi-delta">
                {arrivals.filter((a) => a.status === 'checked_in').length}{' '}
                {isEs ? 'en sala o silla' : 'checked in'}
              </span>
            </article>
            <article className="bt-kpi-card">
              <div className="bt-kpi-top">
                <span>{isEs ? 'Lista de espera' : 'Waitlist'}</span>
                <BellIcon width={16} height={16} />
              </div>
              <p className="bt-kpi-value">{waitlist.filter((w) => !w.offered).length}</p>
              <span className="bt-kpi-delta">
                {isEs ? 'Listos para ocupar huecos' : 'Ready for open slots'}
              </span>
            </article>
            <article className="bt-kpi-card">
              <div className="bt-kpi-top">
                <span>{isEs ? 'Cobrado en mostrador' : 'Collected at desk'}</span>
                <CashIcon width={16} height={16} />
              </div>
              <p className="bt-kpi-value">{formatMinorMoney(collectedMinor, 'MXN', locale)}</p>
              <span className="bt-kpi-delta">{isEs ? 'Turno actual' : 'Current shift'}</span>
            </article>
          </div>

          <form className="bt-card bt-stack" onSubmit={handleWalkInSubmit}>
            <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
              {isEs
                ? '+ Registrar Walk-in / Nueva cita rápida'
                : '+ Register Walk-in / Quick booking'}
            </h2>
            <div className="bt-row">
              <label className="bt-field" style={{ flex: 1.3 }}>
                <span className="bt-label">{isEs ? 'Nombre del cliente' : 'Client name'}</span>
                <input
                  className="bt-input"
                  value={walkInClient}
                  onChange={(e) => setWalkInClient(e.target.value)}
                  placeholder={isEs ? 'Ej. Mauricio Delgado' : 'e.g. Mauricio Delgado'}
                  required
                />
              </label>
              <label className="bt-field" style={{ flex: 1.2 }}>
                <span className="bt-label">{isEs ? 'Servicio' : 'Service'}</span>
                <select
                  className="bt-select"
                  value={walkInService}
                  onChange={(e) => setWalkInService(e.target.value)}
                >
                  {WALKIN_SERVICES.map((s) => (
                    <option key={s.name} value={s.name}>
                      {s.name} ({formatMinorMoney(s.priceMinor, 'MXN', locale)})
                    </option>
                  ))}
                </select>
              </label>
              <label className="bt-field" style={{ flex: 0.9 }}>
                <span className="bt-label">{isEs ? 'Barbero' : 'Barber'}</span>
                <select
                  className="bt-select"
                  value={walkInBarber}
                  onChange={(e) => setWalkInBarber(e.target.value)}
                >
                  <option value="Mateo R.">Mateo R.</option>
                  <option value="Carlos V.">Carlos V.</option>
                  <option value="Sofía G.">Sofía G.</option>
                </select>
              </label>
              <button
                type="submit"
                className="bt-btn bt-btn-primary"
                style={{ alignSelf: 'flex-end' }}
              >
                {isEs ? 'Registrar llegada' : 'Check in walk-in'}
              </button>
            </div>
          </form>

          <section aria-labelledby="arrivals-heading" className="bt-stack">
            <h2 id="arrivals-heading" style={{ margin: 0, fontSize: '1.05rem' }}>
              <span className="bt-row" style={{ gap: '8px' }}>
                <UsersIcon width={16} height={16} />
                <span>{isEs ? 'Llegadas y cobro rápido' : 'Arrivals & quick checkout'}</span>
              </span>
            </h2>
            <div className="bt-table-wrap">
              <table className="bt-table">
                <thead>
                  <tr>
                    <th>{isEs ? 'Hora' : 'Time'}</th>
                    <th>{isEs ? 'Cliente' : 'Client'}</th>
                    <th>{isEs ? 'Servicio' : 'Service'}</th>
                    <th>{isEs ? 'Barbero' : 'Barber'}</th>
                    <th>{isEs ? 'Total' : 'Total'}</th>
                    <th>{isEs ? 'Estado' : 'Status'}</th>
                    <th>{isEs ? 'Acciones' : 'Actions'}</th>
                  </tr>
                </thead>
                <tbody>
                  {arrivals.map((item) => (
                    <tr key={item.id}>
                      <td className="bt-code">{item.timeLabel}</td>
                      <td>
                        <strong>{item.clientName}</strong>{' '}
                        <Badge tone="neutral">{item.source}</Badge>
                      </td>
                      <td>{item.serviceName}</td>
                      <td>{item.barberName}</td>
                      <td className="bt-code">
                        {formatMinorMoney(item.priceMinor, 'MXN', locale)}
                      </td>
                      <td>
                        <Badge
                          tone={
                            item.status === 'paid'
                              ? 'success'
                              : item.status === 'checked_in'
                                ? 'warning'
                                : 'neutral'
                          }
                        >
                          {item.status === 'scheduled'
                            ? isEs
                              ? 'Confirmado'
                              : 'Scheduled'
                            : item.status === 'checked_in'
                              ? isEs
                                ? 'En sala / silla'
                                : 'Checked in'
                              : isEs
                                ? 'Cobrado'
                                : 'Paid'}
                        </Badge>
                      </td>
                      <td>
                        <div className="bt-row">
                          {item.status === 'scheduled' && (
                            <button
                              type="button"
                              className="bt-btn"
                              onClick={() => {
                                setArrivals((prev) =>
                                  prev.map((a) =>
                                    a.id === item.id ? { ...a, status: 'checked_in' } : a,
                                  ),
                                );
                                setFeedback(
                                  isEs
                                    ? `Check-in registrado para ${item.clientName}.`
                                    : `Checked in ${item.clientName}.`,
                                );
                              }}
                            >
                              {isEs ? 'Check-in' : 'Check in'}
                            </button>
                          )}
                          {item.status !== 'paid' && (
                            <button
                              type="button"
                              className="bt-btn bt-btn-primary"
                              onClick={() => {
                                setArrivals((prev) =>
                                  prev.map((a) =>
                                    a.id === item.id ? { ...a, status: 'paid' } : a,
                                  ),
                                );
                                setFeedback(
                                  isEs
                                    ? `Cobro registrado (${formatMinorMoney(item.priceMinor, 'MXN', locale)}) para ${item.clientName}.`
                                    : `Payment recorded for ${item.clientName}.`,
                                );
                              }}
                            >
                              {isEs ? 'Cobrar' : 'Charge'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section aria-labelledby="desk-waitlist-heading" className="bt-card bt-stack">
            <h2 id="desk-waitlist-heading" style={{ margin: 0, fontSize: '1.05rem' }}>
              {isEs ? 'Lista de espera activa' : 'Active waitlist'}
            </h2>
            {waitlist.map((entry) => (
              <div
                key={entry.id}
                className="bt-row"
                style={{
                  justifyContent: 'space-between',
                  padding: '8px 0',
                  borderBottom: '1px solid var(--bt-border)',
                }}
              >
                <div>
                  <strong>{entry.clientName}</strong> · {entry.serviceName}
                  <div className="bt-panel-subtitle" style={{ fontSize: '0.84rem' }}>
                    {entry.windowLabel}
                  </div>
                </div>
                <button
                  type="button"
                  className="bt-btn"
                  disabled={entry.offered}
                  onClick={() => {
                    setWaitlist((prev) =>
                      prev.map((w) => (w.id === entry.id ? { ...w, offered: true } : w)),
                    );
                    setFeedback(
                      isEs
                        ? `Aviso de hueco enviado a ${entry.clientName}.`
                        : `Slot offer sent to ${entry.clientName}.`,
                    );
                  }}
                >
                  {entry.offered
                    ? isEs
                      ? 'Notificado'
                      : 'Notified'
                    : isEs
                      ? 'Ofertar hueco'
                      : 'Offer slot'}
                </button>
              </div>
            ))}
          </section>
        </main>
      </div>
      <MobileBottomNav activeRoute="reception" locale={locale} />
    </div>
  );
}
