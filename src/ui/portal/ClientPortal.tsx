'use client';

import Link from 'next/link';
import { useState } from 'react';
import { buildGoogleCalendarUrl } from '@/modules/booking/domain/ical-export';
import {
  earnStamps,
  generateReferralCode,
  redeemFreeCut,
} from '@/modules/crm/domain/stamps-and-referrals';
import { formatMinorMoney } from '@/ui/admin/api-client';
import { Badge } from '@/ui/components/Badge';
import { BrandMark, CalendarIcon, GiftIcon, ScissorsIcon, StarIcon } from '@/ui/components/Icons';

export interface ClientPortalProps {
  readonly slug: string;
  readonly shopName?: string;
  readonly initialLocale?: 'es' | 'en';
}

interface ClientAppointment {
  readonly id: string;
  readonly dateLabel: string;
  readonly timeLabel: string;
  readonly service: string;
  readonly barber: string;
  readonly priceMinor: number;
  readonly status: 'Confirmada' | 'Reagendada' | 'Cancelada' | 'Completada';
  readonly recurrence?: string;
}

const INITIAL_CLIENT_APPOINTMENTS: readonly ClientAppointment[] = [
  {
    id: 'ca-1',
    dateLabel: 'Sábado 12 Dic',
    timeLabel: '11:00',
    service: 'Corte Clásico + Perfilado de Barba',
    barber: 'Mateo R.',
    priceMinor: 60_000,
    status: 'Confirmada',
    recurrence: 'Quincenal',
  },
  {
    id: 'ca-2',
    dateLabel: 'Viernes 27 Nov',
    timeLabel: '17:30',
    service: 'Corte Clásico + Navaja',
    barber: 'Mateo R.',
    priceMinor: 35_000,
    status: 'Completada',
  },
];

export function ClientPortal({
  slug,
  shopName = 'Barbería Roma Clásica',
  initialLocale = 'es',
}: ClientPortalProps) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const isEs = locale === 'es';
  const [activeTab, setActiveTab] = useState<
    'appointments' | 'stamps' | 'referrals' | 'vip' | 'chat'
  >('appointments');
  const [chatMessages, setChatMessages] = useState<
    readonly { readonly id: string; readonly sender: string; readonly text: string }[]
  >([
    {
      id: 'cm-1',
      sender: 'Recepción',
      text: '¡Hola Diego! Tu cita del Sábado a las 11:00 con Mateo R. está confirmada.',
    },
  ]);
  const [chatDraft, setChatDraft] = useState('');

  const [appointments, setAppointments] = useState<readonly ClientAppointment[]>(
    INITIAL_CLIENT_APPOINTMENTS,
  );
  const [stampCard, setStampCard] = useState({
    stampsCollected: 9,
    stampsRequired: 10,
    freeCutsAvailable: 0,
    totalRedeemed: 1,
  });
  const [referralCode] = useState(() => generateReferralCode('Diego Morales', '4821'));
  const [referralCopied, setReferralCopied] = useState(false);
  const [invitedFriends, setInvitedFriends] = useState<readonly string[]>([
    'Carlos Méndez (+150 pts)',
  ]);
  const [friendName, setFriendName] = useState('');
  const [points, setPoints] = useState(420);
  const [feedback, setFeedback] = useState<string | null>(null);

  function handleReschedule(id: string) {
    setAppointments((prev) =>
      prev.map((a) =>
        a.id === id
          ? { ...a, dateLabel: isEs ? 'Domingo 13 Dic' : 'Sun Dec 13', status: 'Reagendada' }
          : a,
      ),
    );
    setFeedback(
      isEs
        ? 'Cita reagendada para el Domingo 13 Dic a las 11:00.'
        : 'Appointment rescheduled to Sun Dec 13 at 11:00.',
    );
  }

  function handleCancel(id: string) {
    setAppointments((prev) => prev.map((a) => (a.id === id ? { ...a, status: 'Cancelada' } : a)));
    setFeedback(isEs ? 'Cita cancelada sin cargo.' : 'Appointment cancelled without fee.');
  }

  function handleEarnDemoStamp() {
    const res = earnStamps(stampCard, 1);
    setStampCard(res.nextState);
    setFeedback(
      res.newlyUnlockedFreeCuts > 0
        ? isEs
          ? '¡Felicidades! Completaste 10 sellos y desbloqueaste 1 corte gratis.'
          : 'Congrats! You completed 10 stamps and unlocked 1 free cut.'
        : isEs
          ? `Sello agregado. Te faltan ${res.remainingForNextFreeCut} para tu corte gratis.`
          : `Stamp added. ${res.remainingForNextFreeCut} left for a free cut.`,
    );
  }

  function handleRedeemFreeCut() {
    if (stampCard.freeCutsAvailable < 1) return;
    setStampCard(redeemFreeCut(stampCard));
    setFeedback(
      isEs
        ? 'Corte gratis canjeado. Muéstralo en caja o aplícalo en tu próxima reserva.'
        : 'Free cut redeemed. Show it at checkout or apply it to your next booking.',
    );
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bt-background)' }}>
      <header className="bt-topbar">
        <div className="bt-topbar-inner">
          <Link href={`/book/${slug}`} className="bt-brand-wrap">
            <BrandMark />
            <span className="bt-brand">{shopName}</span>
          </Link>
          <div className="bt-row">
            <button
              type="button"
              className="bt-btn bt-btn-ghost"
              onClick={() => setLocale(isEs ? 'en' : 'es')}
            >
              {isEs ? 'EN' : 'ES'}
            </button>
            <Link href={`/book/${slug}`} className="bt-btn bt-btn-primary">
              {isEs ? 'Reservar nueva cita' : 'Book new appointment'}
            </Link>
          </div>
        </div>
      </header>

      <main id="main-content" className="bt-shell bt-stack">
        <div className="bt-panel-header">
          <div>
            <h1 className="bt-page-title">
              {isEs ? 'Portal del Cliente — Diego Morales' : 'Client Portal — Diego Morales'}
            </h1>
            <p className="bt-tagline">
              {isEs
                ? 'Gestiona tus citas, revisa tu tarjeta de sellos digital, refiere amigos y canjea beneficios.'
                : 'Manage appointments, track your digital stamp card, refer friends, and redeem rewards.'}
            </p>
          </div>
          <Badge tone="success">
            <StarIcon width={14} height={14} /> VIP · {points} pts
          </Badge>
        </div>

        <div
          className="bt-row"
          role="tablist"
          aria-label={isEs ? 'Secciones del cliente' : 'Client sections'}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'appointments'}
            className={activeTab === 'appointments' ? 'bt-btn bt-btn-primary' : 'bt-btn'}
            onClick={() => setActiveTab('appointments')}
          >
            <CalendarIcon width={15} height={15} /> {isEs ? 'Mis citas' : 'My appointments'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'stamps'}
            className={activeTab === 'stamps' ? 'bt-btn bt-btn-primary' : 'bt-btn'}
            onClick={() => setActiveTab('stamps')}
          >
            <ScissorsIcon width={15} height={15} /> {isEs ? 'Tarjeta de sellos' : 'Stamp card'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'referrals'}
            className={activeTab === 'referrals' ? 'bt-btn bt-btn-primary' : 'bt-btn'}
            onClick={() => setActiveTab('referrals')}
          >
            <GiftIcon width={15} height={15} /> {isEs ? 'Referidos' : 'Referrals'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'vip'}
            className={activeTab === 'vip' ? 'bt-btn bt-btn-primary' : 'bt-btn'}
            onClick={() => setActiveTab('vip')}
          >
            <StarIcon width={15} height={15} /> {isEs ? 'Puntos y VIP' : 'Points & VIP'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'chat'}
            className={activeTab === 'chat' ? 'bt-btn bt-btn-primary' : 'bt-btn'}
            onClick={() => setActiveTab('chat')}
          >
            {isEs ? 'Chat recepción' : 'Reception chat'}
          </button>
        </div>

        {feedback ? (
          <div
            role="status"
            className="bt-status-box"
            style={{ borderColor: 'var(--bt-brand-brass)' }}
          >
            {feedback}
          </div>
        ) : null}

        {activeTab === 'appointments' ? (
          <section className="bt-stack" aria-label={isEs ? 'Mis citas' : 'My appointments'}>
            <div className="bt-table-wrap">
              <table className="bt-table">
                <thead>
                  <tr>
                    <th>{isEs ? 'Fecha y hora' : 'Date & time'}</th>
                    <th>{isEs ? 'Servicio(s)' : 'Service(s)'}</th>
                    <th>{isEs ? 'Barbero' : 'Barber'}</th>
                    <th>{isEs ? 'Total' : 'Total'}</th>
                    <th>{isEs ? 'Estado' : 'Status'}</th>
                    <th>{isEs ? 'Acciones' : 'Actions'}</th>
                  </tr>
                </thead>
                <tbody>
                  {appointments.map((appt) => (
                    <tr key={appt.id}>
                      <td>
                        <strong>{appt.dateLabel}</strong>
                        <div
                          className="bt-code"
                          style={{ fontSize: '0.8rem', color: 'var(--bt-muted)' }}
                        >
                          {appt.timeLabel}
                          {appt.recurrence ? ` · ${appt.recurrence}` : ''}
                        </div>
                      </td>
                      <td>{appt.service}</td>
                      <td>{appt.barber}</td>
                      <td className="bt-code">
                        {formatMinorMoney(appt.priceMinor, 'MXN', locale)}
                      </td>
                      <td>
                        <Badge
                          tone={
                            appt.status === 'Confirmada' || appt.status === 'Completada'
                              ? 'success'
                              : appt.status === 'Reagendada'
                                ? 'warning'
                                : 'danger'
                          }
                        >
                          {appt.status}
                        </Badge>
                      </td>
                      <td>
                        {appt.status === 'Confirmada' || appt.status === 'Reagendada' ? (
                          <div className="bt-row">
                            <button
                              type="button"
                              className="bt-btn"
                              onClick={() => handleReschedule(appt.id)}
                            >
                              {isEs ? 'Reagendar' : 'Reschedule'}
                            </button>
                            <a
                              className="bt-btn bt-btn-ghost"
                              target="_blank"
                              rel="noopener noreferrer"
                              href={buildGoogleCalendarUrl({
                                id: appt.id,
                                title: `${appt.service} · ${shopName}`,
                                description: `${isEs ? 'Barbero' : 'Barber'}: ${appt.barber}`,
                                location: shopName,
                                startsAtUtcIso: '2026-12-12T17:00:00.000Z',
                                endsAtUtcIso: '2026-12-12T17:45:00.000Z',
                              })}
                            >
                              Google Calendar
                            </a>
                            <button
                              type="button"
                              className="bt-btn bt-btn-ghost"
                              onClick={() => handleCancel(appt.id)}
                            >
                              {isEs ? 'Cancelar' : 'Cancel'}
                            </button>
                          </div>
                        ) : (
                          <span className="bt-tagline">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {activeTab === 'stamps' ? (
          <section
            className="bt-card bt-stack"
            aria-label={isEs ? 'Tarjeta de sellos digital' : 'Digital stamp card'}
          >
            <div className="bt-row" style={{ justifyContent: 'space-between' }}>
              <div>
                <h2 className="bt-section-title">
                  {isEs
                    ? 'Tarjeta de Sellos Digital (10 cortes = 1 gratis)'
                    : 'Digital Stamp Card (10 cuts = 1 free)'}
                </h2>
                <p className="bt-tagline">
                  {isEs
                    ? `Llevas ${stampCard.stampsCollected} de ${stampCard.stampsRequired} sellos · Cortes gratis disponibles: ${stampCard.freeCutsAvailable}`
                    : `${stampCard.stampsCollected} of ${stampCard.stampsRequired} stamps · Free cuts available: ${stampCard.freeCutsAvailable}`}
                </p>
              </div>
              <Badge tone={stampCard.freeCutsAvailable > 0 ? 'success' : 'neutral'}>
                {stampCard.freeCutsAvailable > 0
                  ? isEs
                    ? `${stampCard.freeCutsAvailable} corte(s) gratis`
                    : `${stampCard.freeCutsAvailable} free cut(s)`
                  : `${stampCard.stampsCollected}/${stampCard.stampsRequired}`}
              </Badge>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
                gap: '12px',
              }}
            >
              {Array.from({ length: stampCard.stampsRequired }).map((_, idx) => {
                const filled = idx < stampCard.stampsCollected;
                return (
                  <div
                    key={idx}
                    style={{
                      height: '64px',
                      borderRadius: '14px',
                      border: filled
                        ? '1px solid var(--bt-brand-brass)'
                        : '1px dashed var(--bt-border-strong)',
                      background: filled ? 'var(--bt-ink-950)' : 'var(--bt-slate-50)',
                      color: filled ? '#f3d5a5' : 'var(--bt-muted)',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 700,
                      fontSize: '0.85rem',
                    }}
                  >
                    <span>{filled ? '✓' : idx + 1}</span>
                  </div>
                );
              })}
            </div>

            <div className="bt-row">
              <button type="button" className="bt-btn bt-btn-primary" onClick={handleEarnDemoStamp}>
                {isEs ? 'Registrar sello de visita' : 'Add visit stamp'}
              </button>
              <button
                type="button"
                className="bt-btn"
                disabled={stampCard.freeCutsAvailable < 1}
                onClick={handleRedeemFreeCut}
              >
                {isEs ? 'Canjear corte gratis' : 'Redeem free cut'}
              </button>
            </div>
          </section>
        ) : null}

        {activeTab === 'referrals' ? (
          <section
            className="bt-card bt-stack"
            aria-label={isEs ? 'Programa de referidos' : 'Referral program'}
          >
            <h2 className="bt-section-title">
              {isEs
                ? 'Trae a un amigo y ganen 150 puntos cada uno'
                : 'Refer a friend and earn 150 points each'}
            </h2>
            <p className="bt-tagline">
              {isEs
                ? 'Comparte tu código personal. Cuando tu amigo complete su primera cita, ambos reciben 150 puntos.'
                : 'Share your personal code. When your friend completes their first visit, you both get 150 points.'}
            </p>
            <div className="bt-row">
              <code
                className="bt-code"
                style={{
                  padding: '12px 18px',
                  borderRadius: '12px',
                  background: 'var(--bt-slate-100)',
                  border: '1px solid var(--bt-border-strong)',
                  fontSize: '1.1rem',
                  fontWeight: 700,
                }}
              >
                {referralCode}
              </code>
              <button
                type="button"
                className="bt-btn bt-btn-primary"
                onClick={() => {
                  setReferralCopied(true);
                  setFeedback(
                    isEs
                      ? `Código ${referralCode} copiado para compartir.`
                      : `Code ${referralCode} copied to share.`,
                  );
                }}
              >
                {referralCopied
                  ? isEs
                    ? 'Copiado ✓'
                    : 'Copied ✓'
                  : isEs
                    ? 'Copiar código'
                    : 'Copy code'}
              </button>
            </div>

            <form
              className="bt-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (!friendName.trim()) return;
                setInvitedFriends((prev) => [`${friendName.trim()} (+150 pts)`, ...prev]);
                setPoints((p) => p + 150);
                setFeedback(
                  isEs
                    ? `¡Referido registrado! Sumaste +150 pts por invitar a ${friendName.trim()}.`
                    : `Referral recorded! Earned +150 pts for inviting ${friendName.trim()}.`,
                );
                setFriendName('');
              }}
            >
              <label className="bt-field" style={{ flex: 1 }}>
                <span className="bt-label">{isEs ? 'Invitar a un amigo' : 'Invite a friend'}</span>
                <input
                  className="bt-input"
                  value={friendName}
                  onChange={(e) => setFriendName(e.target.value)}
                  placeholder={isEs ? 'Nombre de tu amigo' : 'Friend name'}
                />
              </label>
              <button type="submit" className="bt-btn" style={{ alignSelf: 'flex-end' }}>
                {isEs ? 'Enviar invitación' : 'Send invite'}
              </button>
            </form>

            <div>
              <strong>{isEs ? 'Amigos referidos:' : 'Referred friends:'}</strong>
              <ul style={{ margin: '8px 0 0', paddingLeft: '18px' }}>
                {invitedFriends.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </div>
          </section>
        ) : null}

        {activeTab === 'vip' ? (
          <section className="bt-kpi-grid" aria-label={isEs ? 'Puntos y VIP' : 'Points & VIP'}>
            <article className="bt-kpi-card">
              <span className="bt-tagline">{isEs ? 'Puntos disponibles' : 'Available points'}</span>
              <p className="bt-kpi-value">{points} pts</p>
              <span className="bt-tagline">
                {isEs ? 'Equivalente a $140 MXN en caja' : 'Worth $140 MXN at POS'}
              </span>
            </article>
            <article className="bt-kpi-card">
              <span className="bt-tagline">{isEs ? 'Membresía activa' : 'Active membership'}</span>
              <p className="bt-kpi-value">Club VIP</p>
              <span className="bt-tagline">
                {isEs ? '2 cortes restantes este mes' : '2 cuts left this month'}
              </span>
            </article>
            <article className="bt-kpi-card">
              <span className="bt-tagline">
                {isEs ? 'Saldo en Gift Card' : 'Gift card balance'}
              </span>
              <p className="bt-kpi-value">$550.00</p>
              <span className="bt-tagline">BT-GIFT-3104</span>
            </article>
          </section>
        ) : null}

        {activeTab === 'chat' ? (
          <section
            className="bt-card bt-stack"
            aria-label={isEs ? 'Chat con recepción' : 'Chat with reception'}
          >
            <h2 className="bt-section-title">
              {isEs ? 'Chat directo con recepción' : 'Direct chat with reception'}
            </h2>
            <div className="bt-stack" style={{ gap: '10px' }}>
              {chatMessages.map((msg) => (
                <div
                  key={msg.id}
                  style={{
                    padding: '12px 14px',
                    borderRadius: '12px',
                    background:
                      msg.sender === 'Diego Morales'
                        ? 'var(--bt-brand-brass-soft)'
                        : 'var(--bt-slate-50)',
                    border: '1px solid var(--bt-border)',
                  }}
                >
                  <strong style={{ fontSize: '0.82rem' }}>{msg.sender}</strong>
                  <p style={{ margin: '4px 0 0' }}>{msg.text}</p>
                </div>
              ))}
            </div>
            <form
              className="bt-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (!chatDraft.trim()) return;
                setChatMessages((prev) => [
                  ...prev,
                  { id: `cm-${Date.now()}`, sender: 'Diego Morales', text: chatDraft.trim() },
                ]);
                setChatDraft('');
                setFeedback(isEs ? 'Mensaje enviado a recepción.' : 'Message sent to reception.');
              }}
            >
              <label className="bt-field" style={{ flex: 1 }}>
                <span className="bt-label">{isEs ? 'Escribe un mensaje' : 'Write a message'}</span>
                <input
                  className="bt-input"
                  value={chatDraft}
                  onChange={(e) => setChatDraft(e.target.value)}
                  placeholder={
                    isEs ? 'Ej. ¿Puedo cambiar mi hora 15 min?' : 'e.g. Can I arrive 15m later?'
                  }
                />
              </label>
              <button
                type="submit"
                className="bt-btn bt-btn-primary"
                style={{ alignSelf: 'flex-end' }}
              >
                {isEs ? 'Enviar' : 'Send'}
              </button>
            </form>
          </section>
        ) : null}
      </main>
    </div>
  );
}
