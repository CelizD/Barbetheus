'use client';

import { useState } from 'react';
import { Badge } from '@/ui/components/Badge';
import { BrandMark, ScissorsIcon, StarIcon } from '@/ui/components/Icons';
import { INITIAL_BARBER_PROFILES, computeBarberRanking } from '@/ui/barbers/barber-profiles';

interface ChairTurn {
  readonly chair: string;
  readonly barberName: string;
  readonly clientName: string;
  readonly serviceName: string;
  readonly status: 'in_chair' | 'ready';
}

interface NextTurn {
  readonly id: string;
  readonly timeLabel: string;
  readonly clientName: string;
  readonly barberName: string;
  readonly serviceName: string;
  readonly tag: 'Cita' | 'Walk-in';
}

const ACTIVE_CHAIRS: readonly ChairTurn[] = [
  {
    chair: 'Silla 1',
    barberName: 'Mateo R.',
    clientName: 'Diego M.',
    serviceName: 'Corte Clásico + Navaja',
    status: 'in_chair',
  },
  {
    chair: 'Silla 2',
    barberName: 'Carlos V.',
    clientName: 'Alejandro S.',
    serviceName: 'Perfilado de Barba + Toalla',
    status: 'in_chair',
  },
  {
    chair: 'Silla 3',
    barberName: 'Sofía G.',
    clientName: 'Ricardo M.',
    serviceName: 'Skin Fade / Degradado',
    status: 'in_chair',
  },
];

const UPCOMING_TURNS: readonly NextTurn[] = [
  {
    id: 'tv-1',
    timeLabel: '11:45',
    clientName: 'Sebastián O.',
    barberName: 'Mateo R.',
    serviceName: 'Skin Fade / Degradado',
    tag: 'Cita',
  },
  {
    id: 'tv-2',
    timeLabel: '12:00',
    clientName: 'Emilio N.',
    barberName: 'Carlos V.',
    serviceName: 'Corte Clásico + Navaja',
    tag: 'Cita',
  },
  {
    id: 'tv-3',
    timeLabel: '12:15',
    clientName: 'Mauricio D.',
    barberName: 'Sofía G.',
    serviceName: 'Ritual Completo',
    tag: 'Walk-in',
  },
];

export interface LobbyTvBoardProps {
  readonly slug: string;
  readonly shopName?: string;
  readonly branchName?: string;
}

export function LobbyTvBoard({
  slug,
  shopName = 'Barbería Roma Clásica',
  branchName = 'Sucursal Roma Norte',
}: LobbyTvBoardProps) {
  const [locale, setLocale] = useState<'es' | 'en'>('es');
  const isEs = locale === 'es';
  const ranked = computeBarberRanking(INITIAL_BARBER_PROFILES);

  return (
    <div className="bt-tv-shell">
      <header className="bt-tv-header">
        <div className="bt-row" style={{ gap: '14px' }}>
          <BrandMark width={32} height={32} />
          <div>
            <h1 className="bt-tv-title">{shopName}</h1>
            <p className="bt-tv-sub">{branchName}</p>
          </div>
        </div>

        <div className="bt-row" style={{ gap: '12px' }}>
          <Badge tone="success">{isEs ? 'En vivo · Sala de espera' : 'Live · Waiting room'}</Badge>
          <div className="bt-tv-wait-pill">
            <span>{isEs ? 'Espera walk-in:' : 'Walk-in wait:'}</span>
            <strong>~15 min</strong>
          </div>
          <button
            type="button"
            className="bt-btn"
            style={{ background: '#1e293b', color: '#f8fafc', borderColor: '#334155' }}
            onClick={() => setLocale((prev) => (prev === 'es' ? 'en' : 'es'))}
          >
            {isEs ? 'EN' : 'ES'}
          </button>
        </div>
      </header>

      <main id="main-content" className="bt-tv-grid">
        <div className="bt-stack" style={{ gap: '20px' }}>
          <section aria-labelledby="tv-chairs-heading" className="bt-stack" style={{ gap: '12px' }}>
            <h2 id="tv-chairs-heading" className="bt-tv-section-title">
              <ScissorsIcon width={18} height={18} /> {isEs ? 'En silla ahora' : 'In chair now'}
            </h2>
            <div className="bt-tv-chairs">
              {ACTIVE_CHAIRS.map((item) => (
                <article key={item.chair} className="bt-tv-chair-card">
                  <div className="bt-row" style={{ justifyContent: 'space-between' }}>
                    <span className="bt-code" style={{ color: '#93c5fd', fontWeight: 700 }}>
                      {item.chair}
                    </span>
                    <Badge tone="success">{isEs ? 'Atendiendo' : 'In service'}</Badge>
                  </div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 700, color: '#ffffff' }}>
                    {item.clientName}
                  </div>
                  <div style={{ color: '#cbd5e1', fontSize: '0.92rem' }}>{item.serviceName}</div>
                  <div style={{ color: '#94a3b8', fontSize: '0.84rem' }}>
                    {isEs ? 'Barbero:' : 'Barber:'}{' '}
                    <strong style={{ color: '#f8fafc' }}>{item.barberName}</strong>
                  </div>
                </article>
              ))}
            </div>
          </section>

          <section aria-labelledby="tv-next-heading" className="bt-stack" style={{ gap: '12px' }}>
            <h2 id="tv-next-heading" className="bt-tv-section-title">
              {isEs ? 'Siguientes turnos' : 'Up next'}
            </h2>
            <div className="bt-tv-queue">
              {UPCOMING_TURNS.map((turn, idx) => (
                <div key={turn.id} className="bt-tv-queue-row">
                  <div className="bt-row" style={{ gap: '14px' }}>
                    <span className="bt-tv-pos">#{idx + 1}</span>
                    <div>
                      <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#ffffff' }}>
                        {turn.clientName}
                      </div>
                      <div style={{ color: '#94a3b8', fontSize: '0.86rem' }}>
                        {turn.serviceName} · {turn.barberName}
                      </div>
                    </div>
                  </div>
                  <div className="bt-row" style={{ gap: '10px' }}>
                    <Badge tone={turn.tag === 'Walk-in' ? 'warning' : 'neutral'}>{turn.tag}</Badge>
                    <span className="bt-code" style={{ fontSize: '1.05rem', color: '#f8fafc' }}>
                      {turn.timeLabel}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>

        <aside className="bt-stack" style={{ gap: '20px' }}>
          <section aria-labelledby="tv-ranking-heading" className="bt-tv-side-card bt-stack">
            <h2 id="tv-ranking-heading" className="bt-tv-section-title" style={{ margin: 0 }}>
              <StarIcon width={18} height={18} /> {isEs ? 'Ranking de barberos' : 'Barber ranking'}
            </h2>
            {ranked.map((barber) => (
              <div
                key={barber.id}
                className="bt-row"
                style={{
                  justifyContent: 'space-between',
                  padding: '10px 0',
                  borderBottom: '1px solid #1e293b',
                }}
              >
                <div className="bt-row" style={{ gap: '10px' }}>
                  <span className={`bt-rank-badge ${barber.rank === 1 ? 'bt-rank-badge-top' : ''}`}>
                    #{barber.rank}
                  </span>
                  <div>
                    <strong style={{ color: '#ffffff' }}>{barber.name}</strong>
                    <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                      {barber.specialization}
                    </div>
                  </div>
                </div>
                <span className="bt-code" style={{ color: '#fbbf24', fontWeight: 700 }}>
                  ★ {barber.averageRating.toFixed(1)}
                </span>
              </div>
            ))}
          </section>

          <section aria-labelledby="tv-qr-heading" className="bt-tv-qr-card">
            <h2
              id="tv-qr-heading"
              style={{ margin: '0 0 6px', fontSize: '1.05rem', color: '#0f172a' }}
            >
              {isEs ? 'Escanea para reservar o calificar' : 'Scan to book or rate'}
            </h2>
            <p style={{ margin: '0 0 14px', fontSize: '0.84rem', color: '#475569' }}>
              {isEs
                ? 'Reserva tu próxima cita, únete al Club VIP o deja reseña a tu barbero.'
                : 'Book your next cut, join Club VIP, or rate your barber.'}
            </p>
            <svg
              width="136"
              height="136"
              viewBox="0 0 21 21"
              role="img"
              aria-label={`QR /book/${slug}`}
              style={{ display: 'block', margin: '0 auto 12px', border: '6px solid #ffffff' }}
            >
              <rect width="21" height="21" fill="#ffffff" />
              <path
                fill="#0f172a"
                d="M1 1h7v7H1V1zm1 1v5h5V2H2zm1 1h3v3H3V3zm10-2h7v7h-7V1zm1 1v5h5V2h-5zm1 1h3v3h-3V3zM1 13h7v7H1v-7zm1 1v5h5v-5H2zm1 1h3v3H3v-3zm6-13h2v2H9V2zm0 4h2v2H9V6zm2 2h2v2h-2V8zm-2 2h2v2H9v-2zm4 0h2v2h-2v-2zm2-2h2v2h-2V8zm2 2h2v2h-2v-2zm-6 2h2v2h-2v-2zm2 2h2v2h-2v-2zm2-2h2v2h-2v-2zm2 2h2v2h-2v-2zm-6 2h2v2h-2v-2zm4 0h2v2h-2v-2zm2 2h2v2h-2v-2zm-4 0h2v2h-2v-2z"
              />
            </svg>
            <a href={`/book/${slug}`} className="bt-btn bt-btn-primary" style={{ width: '100%' }}>
              /book/{slug}
            </a>
          </section>
        </aside>
      </main>
    </div>
  );
}
