import Link from 'next/link';
import { DOMAIN_MODULES } from '@/modules/registry';
import { getMessages, type Locale } from '@/shared/i18n/messages';
import { Badge } from '@/ui/components/Badge';

export default function HomePage() {
  const locale: Locale = 'es';
  const t = getMessages(locale);

  return (
    <div className="bt-shell">
      <header className="bt-header">
        <div>
          <h1 className="bt-brand">{t.app.name}</h1>
          <p className="bt-tagline">{t.app.tagline}</p>
        </div>
        <div className="bt-row">
          <Badge tone="success">{t.app.phaseBadge}</Badge>
          <Link href="/login" className="bt-btn bt-btn-ghost">
            Iniciar sesión
          </Link>
          <Link href="/onboarding" className="bt-btn bt-btn-ghost">
            Crear Barbería
          </Link>
          <Link href="/superadmin" className="bt-btn bt-btn-ghost">
            Super-Admin
          </Link>
          <Link href="/admin" className="bt-btn bt-btn-primary">
            Consola Operativa
          </Link>
        </div>
      </header>

      <main id="main-content">
        <section className="bt-hero" aria-label="Presentación BARBETHEUS">
          <div className="bt-hero-copy">
            <p className="bt-hero-kicker">Volantius · Hospitality &amp; Barber SaaS</p>
            <h2 className="bt-hero-title">
              Precisión operativa para barberías modernas, de la cita al cierre contable.
            </h2>
            <p className="bt-hero-desc">
              Agenda sin dobles reservas, punto de venta en unidades menores exactas, comisiones
              explicables, inventario inmutable y portal público multiempresa con aislamiento RLS.
            </p>
            <div className="bt-row">
              <Link href="/admin" className="bt-btn bt-btn-bronze">
                Abrir Consola Operativa
              </Link>
              <Link href="/onboarding" className="bt-btn bt-btn-on-dark">
                Dar de alta tu barbería
              </Link>
            </div>
            <div className="bt-hero-stats">
              <div>
                <p className="bt-hero-stat-num">11</p>
                <p className="bt-hero-stat-label">Módulos de dominio</p>
              </div>
              <div>
                <p className="bt-hero-stat-num">19</p>
                <p className="bt-hero-stat-label">Migraciones FORCE RLS</p>
              </div>
              <div>
                <p className="bt-hero-stat-num">67</p>
                <p className="bt-hero-stat-label">Rutas Web y API v1</p>
              </div>
            </div>
          </div>
          <div className="bt-hero-media">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/images/hero-barbershop.jpg"
              alt="Interior editorial de barbería moderna con madera de nogal, sillas de piel y luz cálida"
            />
          </div>
        </section>

        <section className="bt-section" aria-labelledby="status-heading">
          <h2 id="status-heading" className="bt-section-title">
            {t.app.statusTitle}
          </h2>
          <p className="bt-section-desc">{t.app.statusDescription}</p>

          <div className="bt-grid">
            <article className="bt-card">
              <p className="bt-card-label">{t.app.healthLabel}</p>
              <p className="bt-card-value bt-code">{t.app.healthValue}</p>
            </article>
            <article className="bt-card">
              <p className="bt-card-label">{t.app.readinessLabel}</p>
              <p className="bt-card-value bt-code">{t.app.readinessValue}</p>
            </article>
            <article className="bt-card">
              <p className="bt-card-label">{t.app.localeLabel}</p>
              <p className="bt-card-value">ES / EN (Intl)</p>
            </article>
            <article className="bt-card">
              <p className="bt-card-label">{t.app.currencyLabel}</p>
              <p className="bt-card-value">{t.app.currencyValue}</p>
            </article>
          </div>
        </section>

        <section className="bt-section" aria-labelledby="modules-heading">
          <h2 id="modules-heading" className="bt-section-title">
            {t.app.modulesTitle}
          </h2>
          <p className="bt-section-desc">{t.app.modulesDescription}</p>

          <div className="bt-grid">
            {DOMAIN_MODULES.map((mod) => (
              <article key={mod.id} className="bt-card">
                <p className="bt-card-label">
                  {mod.schema} · Fase {String(mod.targetPhase).padStart(2, '0')}
                </p>
                <p className="bt-card-value">{mod.id}</p>
                <p className="bt-tagline">{mod.responsibility}</p>
              </article>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
