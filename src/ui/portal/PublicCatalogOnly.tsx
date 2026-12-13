import Link from 'next/link';
import type { PublicPortalCatalog } from '@/modules/core';
import { formatMinorExact } from '@/shared/kernel/money';

export function PublicCatalogOnly({ catalog }: { catalog: PublicPortalCatalog }) {
  return (
    <main id="main-content" className="bt-shell bt-stack bt-mvp">
      <header className="bt-card bt-stack">
        <h1>{catalog.branding.displayName}</h1>
        {catalog.branding.tagline && <p>{catalog.branding.tagline}</p>}
        <p role="status">
          Las reservas en línea no están habilitadas. Solicita tu cita directamente en la barbería.
        </p>
      </header>
      <h2>Servicios</h2>
      {catalog.services.length === 0 && <p>No hay servicios publicados.</p>}
      <div className="bt-live-grid">
        {catalog.services.map((s) => (
          <article key={s.id} className="bt-card bt-stack">
            <h3>{s.name}</h3>
            {s.description && <p>{s.description}</p>}
            <p>
              <strong>{formatMinorExact(s.priceMinor, s.currency)}</strong> · {s.durationMinutes}{' '}
              min
            </p>
            <p>
              {catalog.branches
                .filter((b) => s.branchIds.includes(b.id))
                .map((b) => b.name)
                .join(' · ')}
            </p>
          </article>
        ))}
      </div>
      <p>{catalog.branding.bookingPolicyText}</p>
    </main>
  );
}

export function PublicFeatureUnavailable({ slug, title }: { slug: string; title: string }) {
  return (
    <main id="main-content" className="bt-shell bt-stack bt-mvp">
      <section className="bt-card bt-stack">
        <h1>{title}</h1>
        <p role="status">
          Esta función todavía no está habilitada. Consulta directamente con la recepción de la
          barbería.
        </p>
        <Link className="bt-btn" href={'/book/' + encodeURIComponent(slug)}>
          Ver servicios publicados
        </Link>
      </section>
    </main>
  );
}
