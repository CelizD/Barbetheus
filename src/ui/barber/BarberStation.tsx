'use client';

import { useEffect, useState } from 'react';
import { loadActiveSession } from '@/ui/auth/session-store';
import { Badge } from '@/ui/components/Badge';
import {
  BrandMark,
  CalendarIcon,
  CheckIcon,
  PercentIcon,
  ScissorsIcon,
  StarIcon,
  UsersIcon,
} from '@/ui/components/Icons';
import { formatMinorMoney } from '@/ui/admin/api-client';
import {
  INITIAL_BARBER_PROFILES,
  computeBarberRanking,
  formatStars,
} from '@/ui/barbers/barber-profiles';
import { MobileBottomNav } from '@/ui/components/MobileBottomNav';

type BarberName = 'Mateo R.' | 'Carlos V.' | 'Sofía G.';
type ChairStatus = 'available' | 'in_chair' | 'break';
type VisitStatus = 'arriving' | 'in_service' | 'completed' | 'no_show';

interface BarberVisit {
  readonly id: string;
  readonly barber: BarberName;
  readonly timeLabel: string;
  readonly clientName: string;
  readonly serviceName: string;
  readonly durationMin: number;
  readonly priceMinor: number;
  readonly notes: string;
  readonly status: VisitStatus;
}

const BARBER_RATE_BPS: Record<BarberName, number> = {
  'Mateo R.': 4_000,
  'Carlos V.': 3_500,
  'Sofía G.': 4_000,
};

const INITIAL_VISITS: readonly BarberVisit[] = [
  {
    id: 'bv-1',
    barber: 'Mateo R.',
    timeLabel: '10:00 – 10:45',
    clientName: 'Diego Morales',
    serviceName: 'Corte Clásico + Navaja',
    durationMin: 45,
    priceMinor: 35_000,
    notes: 'Fade medio con navaja, sin loción con alcohol. Cliente VIP.',
    status: 'arriving',
  },
  {
    id: 'bv-2',
    barber: 'Mateo R.',
    timeLabel: '11:00 – 11:45',
    clientName: 'Sebastián Ortiz',
    serviceName: 'Skin Fade / Degradado',
    durationMin: 45,
    priceMinor: 38_000,
    notes: 'Primera visita. Prefiere degradado limpio en los costados.',
    status: 'arriving',
  },
  {
    id: 'bv-3',
    barber: 'Mateo R.',
    timeLabel: '09:00 – 09:45',
    clientName: 'Fernando Aguilar',
    serviceName: 'Ritual Completo (Corte + Barba)',
    durationMin: 75,
    priceMinor: 55_000,
    notes: 'Toalla caliente con aceite de cedro.',
    status: 'completed',
  },
  {
    id: 'bv-4',
    barber: 'Carlos V.',
    timeLabel: '11:00 – 11:30',
    clientName: 'Alejandro Silva',
    serviceName: 'Perfilado de Barba + Toalla',
    durationMin: 30,
    priceMinor: 25_000,
    notes: 'Barba perfilada a tijera y navaja suave.',
    status: 'arriving',
  },
  {
    id: 'bv-5',
    barber: 'Carlos V.',
    timeLabel: '12:00 – 12:45',
    clientName: 'Emilio Navarro',
    serviceName: 'Corte Clásico + Navaja',
    durationMin: 45,
    priceMinor: 35_000,
    notes: 'Tijera arriba, máquina #2 a los lados.',
    status: 'arriving',
  },
  {
    id: 'bv-6',
    barber: 'Sofía G.',
    timeLabel: '11:30 – 12:15',
    clientName: 'Ricardo Mendoza',
    serviceName: 'Skin Fade / Degradado',
    durationMin: 45,
    priceMinor: 38_000,
    notes: 'Línea marcada y acabado mate.',
    status: 'in_service',
  },
  {
    id: 'bv-7',
    barber: 'Sofía G.',
    timeLabel: '12:30 – 13:15',
    clientName: 'Héctor Lozano',
    serviceName: 'Ritual Completo (Corte + Barba)',
    durationMin: 75,
    priceMinor: 55_000,
    notes: 'Prefiere barba corta uniforme #1.5.',
    status: 'arriving',
  },
];

export interface BarberStationProps {
  readonly initialLocale?: 'es' | 'en';
}

export function BarberStation({ initialLocale = 'es' }: BarberStationProps) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const [activeBarber, setActiveBarber] = useState<BarberName>('Mateo R.');
  const [chairStatus, setChairStatus] = useState<ChairStatus>('available');
  const [visits, setVisits] = useState<readonly BarberVisit[]>(INITIAL_VISITS);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [clockedIn, setClockedIn] = useState(true);
  const [leaveRequested, setLeaveRequested] = useState(false);

  useEffect(() => {
    const stored = loadActiveSession();
    if (stored) {
      setVisits([]);
    }
  }, []);

  const isEs = locale === 'es';
  const myVisits = visits.filter((v) => v.barber === activeBarber);
  const nextVisit =
    myVisits.find((v) => v.status === 'in_service') ??
    myVisits.find((v) => v.status === 'arriving') ??
    null;

  const completedVisits = myVisits.filter((v) => v.status === 'completed');
  const rateBps = BARBER_RATE_BPS[activeBarber];
  const myCommissionMinor = completedVisits.reduce(
    (sum, v) => sum + Math.round((v.priceMinor * rateBps) / 10_000),
    0,
  );
  const rankedBarbers = computeBarberRanking(INITIAL_BARBER_PROFILES);
  const myProfile = rankedBarbers.find((b) => b.name === activeBarber) ?? rankedBarbers[0] ?? null;

  function updateVisitStatus(id: string, nextStatus: VisitStatus) {
    setVisits((prev) => prev.map((v) => (v.id === id ? { ...v, status: nextStatus } : v)));
    if (nextStatus === 'in_service') {
      setChairStatus('in_chair');
      setStatusMessage(
        isEs ? 'Servicio iniciado. Tu silla aparece ocupada en recepción.' : 'Service started.',
      );
    } else if (nextStatus === 'completed') {
      setChairStatus('available');
      setStatusMessage(
        isEs
          ? 'Servicio terminado. Listo para cobro en caja y comisión sumada.'
          : 'Service completed and sent to checkout.',
      );
    } else if (nextStatus === 'no_show') {
      setChairStatus('available');
      setStatusMessage(
        isEs
          ? 'Marcado como no se presentó. Recepción puede ofertar el hueco.'
          : 'Marked as no-show.',
      );
    }
  }

  return (
    <div className="bt-admin-layout">
      <aside className="bt-sidebar" aria-label={isEs ? 'Estación del barbero' : 'Barber station'}>
        <div>
          <div className="bt-brand-wrap" style={{ padding: '0 10px' }}>
            <BrandMark width={22} height={22} />
            <p className="bt-sidebar-brand" style={{ padding: 0 }}>
              BARBETHEUS
            </p>
          </div>
          <p className="bt-sidebar-sub">{isEs ? 'Estación de barbero' : 'Barber station'}</p>
        </div>

        <div className="bt-stack" style={{ padding: '0 6px' }}>
          <label className="bt-field">
            <span className="bt-label">{isEs ? 'Tu perfil' : 'Your profile'}</span>
            <select
              className="bt-select"
              value={activeBarber}
              onChange={(e) => {
                setActiveBarber(e.target.value as BarberName);
                setStatusMessage(null);
              }}
              aria-label={isEs ? 'Seleccionar barbero' : 'Select barber'}
            >
              <option value="Mateo R.">Mateo R. (Silla 1)</option>
              <option value="Carlos V.">Carlos V. (Silla 2)</option>
              <option value="Sofía G.">Sofía G. (Silla 3)</option>
            </select>
          </label>

          <label className="bt-field">
            <span className="bt-label">{isEs ? 'Estado de tu silla' : 'Chair status'}</span>
            <select
              className="bt-select"
              value={chairStatus}
              onChange={(e) => setChairStatus(e.target.value as ChairStatus)}
              aria-label={isEs ? 'Estado de silla' : 'Chair status'}
            >
              <option value="available">{isEs ? 'Disponible' : 'Available'}</option>
              <option value="in_chair">{isEs ? 'En silla (atendiendo)' : 'In chair'}</option>
              <option value="break">{isEs ? 'En pausa' : 'On break'}</option>
            </select>
          </label>

          <div
            className="bt-stack"
            style={{ paddingTop: '12px', borderTop: '1px solid var(--bt-border)', gap: '8px' }}
          >
            <span className="bt-label">{isEs ? 'Reloj checador' : 'Time clock'}</span>
            <button
              type="button"
              className={clockedIn ? 'bt-btn' : 'bt-btn bt-btn-primary'}
              onClick={() => {
                setClockedIn((prev) => !prev);
                setStatusMessage(
                  clockedIn
                    ? isEs
                      ? `Salida laboral registrada para ${activeBarber}.`
                      : `Clocked out for ${activeBarber}.`
                    : isEs
                      ? `Entrada laboral registrada para ${activeBarber}.`
                      : `Clocked in for ${activeBarber}.`,
                );
              }}
            >
              {clockedIn
                ? isEs
                  ? 'Marcar salida'
                  : 'Clock out'
                : isEs
                  ? 'Marcar entrada'
                  : 'Clock in'}
            </button>
            <button
              type="button"
              className="bt-btn bt-btn-ghost"
              disabled={leaveRequested}
              onClick={() => {
                setLeaveRequested(true);
                setStatusMessage(
                  isEs
                    ? 'Solicitud de vacaciones/ausencia enviada para aprobación del dueño.'
                    : 'Vacation/leave request sent for owner approval.',
                );
              }}
            >
              {leaveRequested
                ? isEs
                  ? 'Ausencia solicitada ✓'
                  : 'Leave requested ✓'
                : isEs
                  ? 'Solicitar vacaciones'
                  : 'Request time off'}
            </button>
          </div>
        </div>
      </aside>

      <div className="bt-admin-main">
        <header className="bt-context-bar">
          <div className="bt-context-group">
            <Badge
              tone={
                chairStatus === 'available'
                  ? 'success'
                  : chairStatus === 'in_chair'
                    ? 'warning'
                    : 'neutral'
              }
            >
              <ScissorsIcon width={14} height={14} /> {activeBarber} ·{' '}
              {chairStatus === 'available'
                ? isEs
                  ? 'Disponible'
                  : 'Available'
                : chairStatus === 'in_chair'
                  ? isEs
                    ? 'Atendiendo'
                    : 'In service'
                  : isEs
                    ? 'En pausa'
                    : 'On break'}
            </Badge>
            <Badge tone="neutral">Sucursal Roma Norte</Badge>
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
                {isEs ? `Hola, ${activeBarber}` : `Hello, ${activeBarber}`}
              </h1>
              <p className="bt-panel-subtitle">
                {isEs
                  ? 'Solo ves tus propios clientes, notas de corte y tu comisión estimada de hoy.'
                  : 'Focused view with your personal queue, style notes, and estimated daily commission.'}
              </p>
            </div>
          </div>

          {statusMessage && (
            <div role="status" className="bt-status-box">
              <Badge tone="success">OK</Badge>
              <span>{statusMessage}</span>
            </div>
          )}

          <div
            className="bt-kpi-grid"
            aria-label={isEs ? 'Tu resumen de hoy' : 'Your daily summary'}
          >
            <article className="bt-kpi-card">
              <div className="bt-kpi-top">
                <span>{isEs ? 'Mis clientes hoy' : 'My clients today'}</span>
                <CalendarIcon width={16} height={16} />
              </div>
              <p className="bt-kpi-value">{myVisits.length}</p>
              <span className="bt-kpi-delta">
                {myVisits.filter((v) => v.status === 'arriving').length}{' '}
                {isEs ? 'por atender' : 'upcoming'}
              </span>
            </article>
            <article className="bt-kpi-card">
              <div className="bt-kpi-top">
                <span>{isEs ? 'Completados' : 'Completed'}</span>
                <CheckIcon width={16} height={16} />
              </div>
              <p className="bt-kpi-value">{completedVisits.length}</p>
              <span className="bt-kpi-delta">{isEs ? 'Enviados a caja' : 'Sent to POS'}</span>
            </article>
            <article className="bt-kpi-card">
              <div className="bt-kpi-top">
                <span>{isEs ? 'Mi comisión hoy' : 'My commission today'}</span>
                <PercentIcon width={16} height={16} />
              </div>
              <p className="bt-kpi-value">{formatMinorMoney(myCommissionMinor, 'MXN', locale)}</p>
              <span className="bt-kpi-delta">
                {(rateBps / 100).toFixed(0)}% {isEs ? 'sobre servicios' : 'rate'}
              </span>
            </article>
            <article className="bt-kpi-card">
              <div className="bt-kpi-top">
                <span>{isEs ? 'Mis propinas hoy' : 'My tips today'}</span>
                <StarIcon width={16} height={16} />
              </div>
              <p className="bt-kpi-value">
                {formatMinorMoney(completedVisits.length * 8_250, 'MXN', locale)}
              </p>
              <span className="bt-kpi-delta">
                {isEs ? '100% para ti (aparte)' : '100% yours (separate)'}
              </span>
            </article>
          </div>

          {nextVisit ? (
            <section aria-labelledby="next-client-heading" className="bt-next-client-card">
              <div className="bt-stack" style={{ gap: '8px', flex: '1 1 360px' }}>
                <div className="bt-row" style={{ gap: '10px' }}>
                  <Badge tone={nextVisit.status === 'in_service' ? 'success' : 'warning'}>
                    {nextVisit.status === 'in_service'
                      ? isEs
                        ? 'En silla ahora'
                        : 'In chair now'
                      : isEs
                        ? 'Siguiente cliente en llegar'
                        : 'Next client arriving'}
                  </Badge>
                  <span className="bt-code" style={{ color: '#e2e8f0' }}>
                    {nextVisit.timeLabel} · {nextVisit.durationMin} min ·{' '}
                    {formatMinorMoney(nextVisit.priceMinor, 'MXN', locale)}
                  </span>
                </div>

                <div>
                  <h2
                    id="next-client-heading"
                    style={{ margin: '0 0 2px', fontSize: '1.45rem', color: '#ffffff' }}
                  >
                    {nextVisit.clientName}
                  </h2>
                  <p style={{ margin: 0, fontWeight: 600, color: '#93c5fd', fontSize: '0.96rem' }}>
                    {nextVisit.serviceName}
                  </p>
                </div>

                <p style={{ margin: 0, color: '#cbd5e1', fontSize: '0.9rem' }}>
                  <strong style={{ color: '#f8fafc' }}>
                    {isEs ? 'Notas de corte:' : 'Style notes:'}
                  </strong>{' '}
                  {nextVisit.notes}
                </p>
              </div>

              <div className="bt-row" style={{ alignSelf: 'center' }}>
                {nextVisit.status === 'arriving' && (
                  <button
                    type="button"
                    className="bt-btn"
                    style={{
                      background: '#ffffff',
                      color: '#0f172a',
                      borderColor: '#ffffff',
                      fontWeight: 600,
                    }}
                    onClick={() => updateVisitStatus(nextVisit.id, 'in_service')}
                  >
                    {isEs ? 'Iniciar corte' : 'Start service'}
                  </button>
                )}
                {nextVisit.status === 'in_service' && (
                  <button
                    type="button"
                    className="bt-btn"
                    style={{
                      background: '#22c55e',
                      color: '#052e16',
                      borderColor: '#22c55e',
                      fontWeight: 600,
                    }}
                    onClick={() => updateVisitStatus(nextVisit.id, 'completed')}
                  >
                    {isEs ? 'Terminar servicio' : 'Complete service'}
                  </button>
                )}
                {nextVisit.status === 'arriving' && (
                  <button
                    type="button"
                    className="bt-btn"
                    style={{
                      background: 'transparent',
                      color: '#e2e8f0',
                      borderColor: '#475569',
                    }}
                    onClick={() => updateVisitStatus(nextVisit.id, 'no_show')}
                  >
                    {isEs ? 'No se presentó' : 'Mark no-show'}
                  </button>
                )}
              </div>
            </section>
          ) : (
            <div className="bt-card">
              <p className="bt-panel-subtitle" style={{ margin: 0 }}>
                {isEs
                  ? 'No tienes más clientes pendientes por hoy. ¡Buen trabajo!'
                  : 'No more pending clients for today. Great job!'}
              </p>
            </div>
          )}

          <section aria-labelledby="my-queue-heading" className="bt-stack">
            <div className="bt-row" style={{ justifyContent: 'space-between' }}>
              <h2 id="my-queue-heading" style={{ margin: 0, fontSize: '1.05rem' }}>
                <span className="bt-row" style={{ gap: '8px' }}>
                  <UsersIcon width={16} height={16} />
                  <span>{isEs ? 'Mi agenda de hoy' : 'My schedule today'}</span>
                </span>
              </h2>
            </div>

            <div className="bt-table-wrap">
              <table className="bt-table">
                <thead>
                  <tr>
                    <th>{isEs ? 'Hora' : 'Time'}</th>
                    <th>{isEs ? 'Cliente' : 'Client'}</th>
                    <th>{isEs ? 'Servicio' : 'Service'}</th>
                    <th>{isEs ? 'Notas' : 'Notes'}</th>
                    <th>{isEs ? 'Estado' : 'Status'}</th>
                    <th>{isEs ? 'Acción' : 'Action'}</th>
                  </tr>
                </thead>
                <tbody>
                  {myVisits.map((visit) => (
                    <tr key={visit.id}>
                      <td className="bt-code">{visit.timeLabel}</td>
                      <td>
                        <strong>{visit.clientName}</strong>
                      </td>
                      <td>{visit.serviceName}</td>
                      <td>{visit.notes}</td>
                      <td>
                        <Badge
                          tone={
                            visit.status === 'completed'
                              ? 'success'
                              : visit.status === 'in_service'
                                ? 'warning'
                                : visit.status === 'no_show'
                                  ? 'danger'
                                  : 'neutral'
                          }
                        >
                          {visit.status === 'arriving'
                            ? isEs
                              ? 'Por llegar'
                              : 'Arriving'
                            : visit.status === 'in_service'
                              ? isEs
                                ? 'En silla'
                                : 'In chair'
                              : visit.status === 'completed'
                                ? isEs
                                  ? 'Terminado'
                                  : 'Completed'
                                : isEs
                                  ? 'No asistió'
                                  : 'No-show'}
                        </Badge>
                      </td>
                      <td>
                        {visit.status === 'arriving' && (
                          <button
                            type="button"
                            className="bt-btn"
                            onClick={() => updateVisitStatus(visit.id, 'in_service')}
                          >
                            {isEs ? 'Iniciar' : 'Start'}
                          </button>
                        )}
                        {visit.status === 'in_service' && (
                          <button
                            type="button"
                            className="bt-btn bt-btn-primary"
                            onClick={() => updateVisitStatus(visit.id, 'completed')}
                          >
                            {isEs ? 'Terminar' : 'Finish'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {myProfile ? (
            <section aria-labelledby="my-profile-reviews-heading" className="bt-card bt-stack">
              <div className="bt-row" style={{ justifyContent: 'space-between' }}>
                <div className="bt-row" style={{ gap: '12px' }}>
                  <div
                    className="bt-barber-avatar"
                    style={{ background: myProfile.avatarAccent }}
                    aria-hidden="true"
                  >
                    <span>{myProfile.avatarInitials}</span>
                  </div>
                  <div>
                    <h2 id="my-profile-reviews-heading" style={{ margin: 0, fontSize: '1.05rem' }}>
                      {isEs ? 'Mi perfil público y ranking' : 'My public profile & ranking'}
                    </h2>
                    <p className="bt-panel-subtitle" style={{ margin: '2px 0 0' }}>
                      {myProfile.specialization}
                    </p>
                  </div>
                </div>
                <div className="bt-row">
                  <span
                    className={`bt-rank-badge ${myProfile.rank === 1 ? 'bt-rank-badge-top' : ''}`}
                  >
                    <StarIcon width={12} height={12} /> #{myProfile.rank} · ★{' '}
                    {myProfile.averageRating.toFixed(1)} ({myProfile.reviewCount})
                  </span>
                </div>
              </div>

              <div className="bt-trait-list">
                {myProfile.characteristics.map((trait) => (
                  <span key={trait} className="bt-trait-chip">
                    {trait}
                  </span>
                ))}
              </div>

              <div
                className="bt-portfolio-grid"
                aria-label={isEs ? 'Mi portafolio de cortes' : 'My haircut portfolio'}
              >
                {myProfile.portfolio.map((cut) => (
                  <article key={cut.id} className="bt-portfolio-item">
                    <div
                      className="bt-portfolio-visual"
                      style={{
                        background: `linear-gradient(135deg, ${cut.accent} 0%, #334155 100%)`,
                      }}
                    >
                      <span
                        className="bt-rank-badge"
                        style={{ background: 'rgba(255,255,255,0.92)' }}
                      >
                        {cut.styleTag}
                      </span>
                      <ScissorsIcon width={16} height={16} />
                    </div>
                    <div className="bt-portfolio-body">
                      <strong style={{ fontSize: '0.86rem' }}>{cut.title}</strong>
                      <span
                        className="bt-panel-subtitle"
                        style={{ margin: 0, fontSize: '0.76rem' }}
                      >
                        {cut.finishNote}
                      </span>
                    </div>
                  </article>
                ))}
              </div>

              <div className="bt-stack" style={{ gap: '8px' }}>
                {myProfile.reviews.map((rev) => (
                  <div
                    key={rev.id}
                    style={{
                      padding: '8px 0',
                      borderTop: '1px solid var(--bt-border)',
                    }}
                  >
                    <div className="bt-row" style={{ justifyContent: 'space-between' }}>
                      <strong>{rev.authorName}</strong>
                      <span className="bt-code" style={{ color: '#b45309' }}>
                        {formatStars(rev.rating)}
                      </span>
                    </div>
                    <p className="bt-panel-subtitle" style={{ margin: '2px 0 0' }}>
                      {rev.comment}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </main>
      </div>
      <MobileBottomNav activeRoute="barber" locale={locale} />
    </div>
  );
}
