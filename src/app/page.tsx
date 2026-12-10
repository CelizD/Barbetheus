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
