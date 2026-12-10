import Link from 'next/link';
import { DOMAIN_MODULES } from '@/modules/registry';
import { getMessages, type Locale } from '@/shared/i18n/messages';
import { Badge } from '@/ui/components/Badge';

const WORKSPACES = [
  {
    href: '/admin',
    title: 'Consola Operativa',
    tag: 'Operación diaria',
    desc: 'Agenda por sucursal, punto de venta y caja, comisiones, inventario y reportes.',
  },
  {
    href: '/onboarding',
    title: 'Alta de Barbería',
    tag: 'Autoservicio',
    desc: 'Crea un nuevo tenant, primera sucursal, roles RBAC y catálogo inicial en 3 pasos.',
  },
  {
    href: '/login',
    title: 'Acceso con MFA',
    tag: 'Seguridad IAM',
    desc: 'Inicio de sesión verificado con código TOTP de 6 dígitos y sesiones en memoria.',
  },
  {
    href: '/superadmin',
    title: 'Volantius Super-Admin',
    tag: 'Gobierno SaaS',
    desc: 'Supervisión multiempresa, suscripciones y grants de soporte auditados.',
  },
] as const;

export default function HomePage() {
  const locale: Locale = 'es';
  const t = getMessages(locale);

  return (
    <div>
      <header className="bt-topbar">
        <div className="bt-topbar-inner">
          <div className="bt-row">
            <h1 className="bt-brand">{t.app.name}</h1>
            <Badge tone="success">{t.app.phaseBadge}</Badge>
          </div>
          <nav aria-label="Navegación principal" className="bt-row">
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
          </nav>
        </div>
      </header>

      <main id="main-content" className="bt-shell">
        <section aria-labelledby="workspaces-heading">
          <h2 id="workspaces-heading" className="bt-page-title">
            {t.app.tagline}
          </h2>
          <p className="bt-section-desc">
            Selecciona un espacio de trabajo para operar sucursales, registrar una barbería o
            auditar la plataforma.
          </p>

          <div className="bt-grid">
            {WORKSPACES.map((ws) => (
              <Link key={ws.href} href={ws.href} className="bt-card-link">
                <div>
                  <span className="bt-card-label">{ws.tag}</span>
                  <p className="bt-card-value">{ws.title}</p>
                  <p className="bt-tagline">{ws.desc}</p>
                </div>
                <span className="bt-link" style={{ fontSize: '0.8125rem' }}>
                  Abrir {ws.href} →
                </span>
              </Link>
            ))}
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

          <div className="bt-table-wrap">
            <table className="bt-table">
              <thead>
                <tr>
                  <th>Módulo</th>
                  <th>Esquema</th>
                  <th>Fase</th>
                  <th>Responsabilidad</th>
                </tr>
              </thead>
              <tbody>
                {DOMAIN_MODULES.map((mod) => (
                  <tr key={mod.id}>
                    <td className="bt-code" style={{ fontWeight: 600 }}>
                      {mod.id}
                    </td>
                    <td className="bt-code">{mod.schema}.*</td>
                    <td className="bt-num">Fase {String(mod.targetPhase).padStart(2, '0')}</td>
                    <td>{mod.responsibility}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
