'use client';

import { useState } from 'react';
import { Badge } from '@/ui/components/Badge';
import { ScissorsIcon, StarIcon } from '@/ui/components/Icons';
import {
  INITIAL_BARBER_PROFILES,
  computeBarberRanking,
  formatStars,
  type BarberProfile,
} from './barber-profiles';

export interface BarberProfilesShowcaseProps {
  readonly locale: 'es' | 'en';
  readonly selectedBarberName: string | null;
  readonly onSelectBarber: (barberName: string) => void;
}

export function BarberProfilesShowcase({
  locale,
  selectedBarberName,
  onSelectBarber,
}: BarberProfilesShowcaseProps) {
  const isEs = locale === 'es';
  const [profiles, setProfiles] = useState<readonly BarberProfile[]>(INITIAL_BARBER_PROFILES);
  const [expandedBarberId, setExpandedBarberId] = useState<string>(
    INITIAL_BARBER_PROFILES[0]?.id ?? '',
  );

  // Review form state
  const [reviewBarberId, setReviewBarberId] = useState<string>(
    INITIAL_BARBER_PROFILES[0]?.id ?? '',
  );
  const [reviewRating, setReviewRating] = useState<1 | 2 | 3 | 4 | 5>(5);
  const [reviewAuthor, setReviewAuthor] = useState('');
  const [reviewComment, setReviewComment] = useState('');
  const [reviewSavedMsg, setReviewSavedMsg] = useState<string | null>(null);

  const ranked = computeBarberRanking(profiles);
  const expandedBarber = ranked.find((b) => b.id === expandedBarberId) ?? ranked[0] ?? null;

  function handleReviewSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (reviewAuthor.trim().length < 2 || reviewComment.trim().length < 4) {
      return;
    }
    const targetBarber = profiles.find((p) => p.id === reviewBarberId);
    if (!targetBarber) return;

    setProfiles((prev) =>
      prev.map((barber) =>
        barber.id === reviewBarberId
          ? {
              ...barber,
              reviews: [
                {
                  id: `rev-${Date.now()}`,
                  authorName: reviewAuthor.trim(),
                  rating: reviewRating,
                  comment: reviewComment.trim(),
                  serviceName: isEs ? 'Servicio verificado' : 'Verified visit',
                  dateLabel: isEs ? 'Recién publicada' : 'Just now',
                },
                ...barber.reviews,
              ],
            }
          : barber,
      ),
    );
    setExpandedBarberId(reviewBarberId);
    setReviewSavedMsg(
      isEs
        ? `¡Gracias, ${reviewAuthor.trim()}! Tu reseña para ${targetBarber.name} actualizó el ranking.`
        : `Thanks, ${reviewAuthor.trim()}! Your review for ${targetBarber.name} updated the ranking.`,
    );
    setReviewAuthor('');
    setReviewComment('');
    setReviewRating(5);
  }

  return (
    <section
      aria-labelledby="barbers-ranking-heading"
      className="bt-stack"
      style={{ marginTop: '40px' }}
    >
      <div className="bt-panel-header">
        <div>
          <h2 id="barbers-ranking-heading" className="bt-page-title" style={{ margin: 0 }}>
            {isEs
              ? 'Ranking de barberos, especialidades y reseñas'
              : 'Barber ranking, specialties & reviews'}
          </h2>
          <p className="bt-section-desc" style={{ margin: '4px 0 0' }}>
            {isEs
              ? 'Conoce la foto, especialización, características y calificación real de cada barbero antes de reservar.'
              : 'Explore each barber profile, photo, specialty, traits, and verified client ratings.'}
          </p>
        </div>
        {ranked[0] ? (
          <Badge tone="success">
            <StarIcon width={14} height={14} /> #1 {ranked[0].name} (
            {ranked[0].averageRating.toFixed(1)})
          </Badge>
        ) : null}
      </div>

      <div className="bt-barber-grid">
        {ranked.map((barber) => {
          const isSelected = selectedBarberName === barber.name;
          return (
            <article
              key={barber.id}
              className={`bt-barber-card ${isSelected ? 'bt-barber-card-selected' : ''}`}
            >
              <div
                className="bt-row"
                style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}
              >
                <div className="bt-row" style={{ gap: '12px' }}>
                  <div
                    className="bt-barber-avatar"
                    style={{ background: barber.avatarAccent }}
                    aria-hidden="true"
                  >
                    {barber.photoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={barber.photoUrl} alt={barber.name} className="bt-barber-photo" />
                    ) : (
                      <span>{barber.avatarInitials}</span>
                    )}
                  </div>
                  <div>
                    <div className="bt-row" style={{ gap: '6px' }}>
                      <strong style={{ fontSize: '1rem' }}>{barber.name}</strong>
                      <span
                        className={`bt-rank-badge ${barber.rank === 1 ? 'bt-rank-badge-top' : ''}`}
                      >
                        #{barber.rank}
                      </span>
                    </div>
                    <div className="bt-tagline" style={{ margin: '2px 0 0' }}>
                      {barber.chairLabel} · {barber.experienceYears}{' '}
                      {isEs ? 'años exp.' : 'yrs exp.'}
                    </div>
                  </div>
                </div>

                <div style={{ textAlign: 'right' }}>
                  <div className="bt-code" style={{ fontWeight: 700, color: '#b45309' }}>
                    ★ {barber.averageRating.toFixed(1)}
                  </div>
                  <div className="bt-tagline" style={{ margin: 0, fontSize: '0.78rem' }}>
                    {barber.reviewCount} {isEs ? 'reseñas' : 'reviews'}
                  </div>
                </div>
              </div>

              <div className="bt-row" style={{ gap: '6px' }}>
                <Badge tone="neutral">
                  <ScissorsIcon width={13} height={13} /> {barber.specialization}
                </Badge>
              </div>

              <p className="bt-tagline" style={{ margin: 0 }}>
                {barber.bio}
              </p>

              <div
                className="bt-trait-list"
                aria-label={isEs ? 'Características' : 'Characteristics'}
              >
                {barber.characteristics.map((trait) => (
                  <span key={trait} className="bt-trait-chip">
                    {trait}
                  </span>
                ))}
              </div>

              <div
                className="bt-row"
                style={{ justifyContent: 'space-between', marginTop: 'auto', paddingTop: '8px' }}
              >
                <button
                  type="button"
                  className={isSelected ? 'bt-btn bt-btn-primary' : 'bt-btn'}
                  onClick={() => onSelectBarber(barber.name)}
                >
                  {isSelected
                    ? isEs
                      ? 'Barbero elegido'
                      : 'Selected barber'
                    : isEs
                      ? 'Elegir barbero'
                      : 'Choose barber'}
                </button>
                <button
                  type="button"
                  className="bt-btn bt-btn-ghost"
                  onClick={() => setExpandedBarberId(barber.id)}
                >
                  {isEs ? 'Ver reseñas' : 'View reviews'}
                </button>
              </div>
            </article>
          );
        })}
      </div>

      <div className="bt-grid-2">
        {expandedBarber ? (
          <div className="bt-card bt-stack">
            <div className="bt-row" style={{ justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: '1.05rem' }}>
                {isEs
                  ? `Portafolio y reseñas de ${expandedBarber.name}`
                  : `Portfolio & reviews for ${expandedBarber.name}`}
              </h3>
              <Badge tone="success">
                #{expandedBarber.rank} · ★ {expandedBarber.averageRating.toFixed(1)}
              </Badge>
            </div>

            <div
              className="bt-portfolio-grid"
              aria-label={isEs ? 'Portafolio de cortes' : 'Haircut portfolio'}
            >
              {expandedBarber.portfolio.map((cut) => (
                <article key={cut.id} className="bt-portfolio-item">
                  <div
                    className="bt-portfolio-visual"
                    style={
                      cut.imageUrl
                        ? { backgroundImage: `url(${cut.imageUrl})` }
                        : {
                            background: `linear-gradient(135deg, ${cut.accent} 0%, #334155 100%)`,
                          }
                    }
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
                    <span className="bt-tagline" style={{ margin: 0, fontSize: '0.76rem' }}>
                      {cut.finishNote}
                    </span>
                  </div>
                </article>
              ))}
            </div>

            {expandedBarber.reviews.map((rev) => (
              <div
                key={rev.id}
                style={{
                  padding: '10px 0',
                  borderBottom: '1px solid var(--bt-border)',
                }}
              >
                <div
                  className="bt-row"
                  style={{ justifyContent: 'space-between', marginBottom: '4px' }}
                >
                  <strong>{rev.authorName}</strong>
                  <span className="bt-code" style={{ color: '#b45309' }}>
                    {formatStars(rev.rating)}
                  </span>
                </div>
                <p style={{ margin: '0 0 4px', fontSize: '0.9rem' }}>{rev.comment}</p>
                <span className="bt-tagline" style={{ fontSize: '0.78rem' }}>
                  {rev.serviceName} · {rev.dateLabel}
                </span>
              </div>
            ))}
          </div>
        ) : null}

        <form className="bt-card bt-stack" onSubmit={handleReviewSubmit}>
          <h3 style={{ margin: 0, fontSize: '1.05rem' }}>
            {isEs ? 'Califica a tu barbero' : 'Rate your barber'}
          </h3>
          <p className="bt-tagline" style={{ margin: 0 }}>
            {isEs
              ? 'Tu opinión ayuda a otros clientes y actualiza el Ranking en vivo.'
              : 'Your feedback helps other clients and updates the live Ranking.'}
          </p>

          <label className="bt-field">
            <span className="bt-label">{isEs ? 'Barbero' : 'Barber'}</span>
            <select
              className="bt-select"
              value={reviewBarberId}
              onChange={(e) => setReviewBarberId(e.target.value)}
              aria-label={isEs ? 'Barbero a calificar' : 'Barber to review'}
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — {p.specialization}
                </option>
              ))}
            </select>
          </label>

          <div className="bt-field">
            <span className="bt-label">{isEs ? 'Calificación' : 'Rating'}</span>
            <div className="bt-row" role="radiogroup" aria-label={isEs ? 'Estrellas' : 'Stars'}>
              {([1, 2, 3, 4, 5] as const).map((star) => (
                <button
                  key={star}
                  type="button"
                  className={`bt-star-btn ${reviewRating >= star ? 'bt-star-btn-active' : ''}`}
                  aria-label={`${star} ${isEs ? 'estrellas' : 'stars'}`}
                  aria-pressed={reviewRating === star}
                  onClick={() => setReviewRating(star)}
                >
                  ★ {star}
                </button>
              ))}
            </div>
          </div>

          <label className="bt-field">
            <span className="bt-label">{isEs ? 'Tu nombre' : 'Your name'}</span>
            <input
              className="bt-input"
              value={reviewAuthor}
              onChange={(e) => setReviewAuthor(e.target.value)}
              placeholder={isEs ? 'Ej. Roberto Díaz' : 'e.g. Robert Diaz'}
              required
            />
          </label>

          <label className="bt-field">
            <span className="bt-label">{isEs ? 'Tu reseña' : 'Your review'}</span>
            <textarea
              className="bt-input"
              rows={3}
              value={reviewComment}
              onChange={(e) => setReviewComment(e.target.value)}
              placeholder={
                isEs
                  ? 'Cuéntanos qué tal te quedó el corte y el trato...'
                  : 'Tell us about your haircut and experience...'
              }
              required
            />
          </label>

          <button type="submit" className="bt-btn bt-btn-primary">
            {isEs ? 'Publicar reseña' : 'Publish review'}
          </button>

          {reviewSavedMsg ? (
            <p
              role="status"
              className="bt-tagline"
              style={{ color: 'var(--bt-success)', fontWeight: 600, margin: 0 }}
            >
              {reviewSavedMsg}
            </p>
          ) : null}
        </form>
      </div>
    </section>
  );
}
