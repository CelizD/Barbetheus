import Link from 'next/link';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { Badge } from '@/ui/components/Badge';
import {
  BoxIcon,
  BrandMark,
  CalendarIcon,
  CashIcon,
  CheckIcon,
  GlobeIcon,
  MessageIcon,
  PercentIcon,
} from '@/ui/components/Icons';

export const dynamic = 'force-dynamic';

const FEATURES = [
  {
    icon: CalendarIcon,
    title: 'Agenda sin dobles reservas',
    desc: 'Control por silla y barbero con bloqueo en tiempo real, reprogramación segura y lista de espera automática.',
  },
  {
    icon: CashIcon,
    title: 'Punto de venta, caja y tickets',
    desc: 'Cobro con tarjeta, efectivo o transferencia, tickets térmicos 58/80 mm, comprobantes CFDI 4.0 y arqueo diario.',
  },
  {
    icon: PercentIcon,
    title: 'Comisiones automáticas por barbero',
    desc: 'Reglas por porcentaje, tramos o monto fijo con desglose transparente para cada corte y producto vendido.',
  },
  {
    icon: GlobeIcon,
    title: 'Portal de reservas 24/7 con tu marca',
    desc: 'Tus clientes eligen sucursal, servicio y barbero desde su celular en segundos, sin descargar aplicaciones.',
  },
  {
    icon: BoxIcon,
    title: 'Inventario y traspasos entre sucursales',
    desc: 'Kardex inmutable, alertas de stock mínimo, recepción de proveedores y control de mercancía en tránsito.',
  },
  {
    icon: MessageIcon,
    title: 'WhatsApp, correo y fidelización',
    desc: 'Recordatorios automáticos por WhatsApp, tarjetas de regalo, promociones y membresías mensuales de clientes.',
  },
] as const;

const PLANS = [
  {
    name: 'Starter',
    price: '$790 MXN',
    period: '/ mes',
    desc: 'Para barberías independientes que buscan ordenar agenda y caja.',
    featured: false,
    items: [
      '1 sucursal y hasta 5 barberos',
      'Agenda online y portal público',
      'POS, cierre de caja y tickets',
      'Recordatorios por correo',
    ],
  },
  {
    name: 'Growth',
    price: '$1,590 MXN',
    period: '/ mes',
    desc: 'Para negocios en crecimiento con varias sillas, inventario y WhatsApp.',
    featured: true,
    items: [
      'Hasta 5 sucursales y 25 barberos',
      'Comisiones automáticas y reportes',
      'Inventario, traspasos y tarjetas de regalo',
      'Recordatorios WhatsApp + PWA offline',
    ],
  },
  {
    name: 'Enterprise',
    price: 'A medida',
    period: '',
    desc: 'Para cadenas de barberías con múltiples plazas y control corporativo.',
    featured: false,
    items: [
      'Sucursales y personal ilimitados',
      'Facturación CFDI 4.0 y exportación contable',
      'Soporte dedicado y auditoría avanzada',
      'Panel corporativo multiempresa',
    ],
  },
] as const;

const PREVIEW_APPOINTMENTS = [
  {
    time: '10:00',
    initials: 'DM',
    client: 'Diego Morales',
    service: 'Corte Clásico + Navaja',
    barber: 'Mateo R.',
    status: 'Confirmada',
  },
  {
    time: '10:45',
    initials: 'AS',
    client: 'Alejandro Silva',
    service: 'Perfilado de Barba',
    barber: 'Carlos V.',
    status: 'En silla',
  },
  {
    time: '11:30',
    initials: 'RG',
    client: 'Roberto Gómez',
    service: 'Corte Ejecutivo',
    barber: 'Mateo R.',
    status: 'Confirmada',
  },
] as const;

export default function HomePage() {
  if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp') {
    return (
      <div>
        <header className="bt-topbar">
          <div className="bt-topbar-inner">
            <Link href="/" className="bt-brand-wrap">
              <BrandMark />
              <span className="bt-brand">BARBETHEUS</span>
            </Link>
            <Link href="/login" className="bt-btn bt-btn-primary">
              Iniciar sesión
            </Link>
          </div>
        </header>
        <main id="main-content" className="bt-shell">
          <section className="bt-section" aria-labelledby="mvp-heading">
            <Badge tone="neutral">Versión simplificada en preparación</Badge>
            <h1 id="mvp-heading" className="bt-page-title">
              Tu barbería, organizada en un solo lugar.
            </h1>
            <p className="bt-section-desc">
              Agenda, clientes, servicios, equipo y caja en un espacio privado para tu negocio.
            </p>
            <p className="bt-section-desc">
              El acceso de nuevas barberías lo gestiona Volantius. No existe registro público.
            </p>
            <Link href="/login" className="bt-btn bt-btn-primary">
              Acceder a mi barbería
            </Link>
          </section>
        </main>
      </div>
    );
  }

  return (
    <div>
      <header className="bt-topbar">
        <div className="bt-topbar-inner">
          <Link href="/" className="bt-brand-wrap">
            <BrandMark />
            <span className="bt-brand">BARBETHEUS</span>
          </Link>
          <nav aria-label="Navegación principal" className="bt-row">
            <a href="#funciones" className="bt-btn bt-btn-ghost">
              Funciones
            </a>
            <a href="#planes" className="bt-btn bt-btn-ghost">
              Planes
            </a>
            <Link href="/login" className="bt-btn bt-btn-ghost">
              Iniciar sesión
            </Link>
            <Link href="/onboarding" className="bt-btn bt-btn-primary">
              Crear mi barbería
            </Link>
          </nav>
        </div>
      </header>

      <main id="main-content">
        <section className="bt-landing-hero" aria-labelledby="hero-title">
          <div className="bt-landing-hero-inner">
            <div>
              <h1 id="hero-title" className="bt-hero-heading">
                El sistema todo en uno para operar y hacer crecer tu barbería.
              </h1>
              <p className="bt-hero-lead">
                Administra agenda, cobros en caja, comisiones de barberos, inventario y reservas
                online desde una sola plataforma rápida, confiable y pensada para el ritmo diario
                del local.
              </p>
              <div className="bt-row">
                <Link href="/onboarding" className="bt-btn bt-btn-primary">
                  Crear mi barbería en 2 min
                </Link>
                <Link href="/login" className="bt-btn">
                  Iniciar sesión
                </Link>
              </div>
              <div className="bt-hero-trust">
                <span className="bt-hero-trust-item">
                  <CheckIcon /> Sin comisiones por reserva
                </span>
                <span className="bt-hero-trust-item">
                  <CheckIcon /> Funciona en celular y escritorio (PWA)
                </span>
                <span className="bt-hero-trust-item">
                  <CheckIcon /> Multi-sucursal y multi-moneda (MXN/USD)
                </span>
              </div>
            </div>

            <div className="bt-hero-visual-stack" aria-label="Vista previa de operación diaria">
              <div className="bt-hero-photo-frame">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/images/barbetheus-studio.jpg"
                  alt="Interior arquitectónico de una barbería moderna operando con BARBETHEUS"
                  className="bt-hero-photo"
                />
                <div className="bt-hero-photo-caption">
                  <span>Sucursal Roma Norte · Hoy</span>
                  <Badge tone="success">En operación</Badge>
                </div>
              </div>

              <div className="bt-preview-window">
                <div className="bt-preview-body">
                  <div className="bt-preview-metrics">
                    <div className="bt-preview-metric">
                      <span className="bt-card-label" style={{ margin: 0 }}>
                        Ingresos hoy
                      </span>
                      <p className="bt-preview-metric-val">$14,850</p>
                    </div>
                    <div className="bt-preview-metric">
                      <span className="bt-card-label" style={{ margin: 0 }}>
                        Citas del día
                      </span>
                      <p className="bt-preview-metric-val">26 / 30</p>
                    </div>
                    <div className="bt-preview-metric">
                      <span className="bt-card-label" style={{ margin: 0 }}>
                        Ocupación
                      </span>
                      <p className="bt-preview-metric-val">87%</p>
                    </div>
                  </div>

                  <div className="bt-preview-list">
                    {PREVIEW_APPOINTMENTS.map((appt) => (
                      <div key={appt.time} className="bt-preview-row">
                        <div className="bt-person-cell">
                          <span className="bt-avatar" aria-hidden="true">
                            {appt.initials}
                          </span>
                          <div>
                            <div style={{ fontWeight: 600 }}>{appt.client}</div>
                            <div style={{ fontSize: '0.78rem', color: 'var(--bt-muted)' }}>
                              {appt.service} · {appt.barber}
                            </div>
                          </div>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <div className="bt-code" style={{ fontWeight: 600 }}>
                            {appt.time}
                          </div>
                          <div
                            style={{
                              fontSize: '0.75rem',
                              fontWeight: 600,
                              color: 'var(--bt-success)',
                            }}
                          >
                            {appt.status}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <div className="bt-shell">
          <section id="funciones" className="bt-section" aria-labelledby="features-heading">
            <h2 id="features-heading" className="bt-page-title">
              Todo lo que necesitas en el mostrador y en administración
            </h2>
            <p className="bt-section-desc">
              Diseñado para recepcionistas, barberos y dueños que necesitan claridad en cada turno y
              corte de caja.
            </p>
            <div className="bt-feature-grid">
              {FEATURES.map((feat) => {
                const Icon = feat.icon;
                return (
                  <article key={feat.title} className="bt-feature-card">
                    <span className="bt-icon-box">
                      <Icon />
                    </span>
                    <h3 className="bt-card-value">{feat.title}</h3>
                    <p className="bt-tagline" style={{ margin: 0 }}>
                      {feat.desc}
                    </p>
                  </article>
                );
              })}
            </div>
          </section>

          <section
            id="planes"
            className="bt-section"
            aria-labelledby="pricing-heading"
            style={{ marginTop: '56px' }}
          >
            <h2 id="pricing-heading" className="bt-page-title">
              Planes simples que escalan con tus sucursales
            </h2>
            <p className="bt-section-desc">
              Empieza en minutos con el alta guiada y cambia de plan cuando agregues nuevas sillas o
              ubicaciones.
            </p>
            <div className="bt-pricing-grid">
              {PLANS.map((plan) => (
                <article
                  key={plan.name}
                  className={plan.featured ? 'bt-plan-card bt-plan-card-featured' : 'bt-plan-card'}
                >
                  <div>
                    <div className="bt-row" style={{ justifyContent: 'space-between' }}>
                      <h3 className="bt-section-title" style={{ margin: 0 }}>
                        {plan.name}
                      </h3>
                      {plan.featured ? <Badge tone="success">Más elegido</Badge> : null}
                    </div>
                    <p className="bt-plan-price">
                      {plan.price}{' '}
                      <span style={{ fontSize: '0.875rem', fontWeight: 500, opacity: 0.75 }}>
                        {plan.period}
                      </span>
                    </p>
                    <p
                      style={{
                        margin: '8px 0 18px',
                        fontSize: '0.875rem',
                        color: 'var(--bt-muted)',
                      }}
                    >
                      {plan.desc}
                    </p>
                    <ul className="bt-plan-list">
                      {plan.items.map((item) => (
                        <li key={item}>
                          <CheckIcon />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <Link
                    href="/onboarding"
                    className="bt-btn bt-btn-primary"
                    style={{ width: '100%' }}
                  >
                    Comenzar con {plan.name}
                  </Link>
                </article>
              ))}
            </div>
          </section>
        </div>
      </main>

      <footer className="bt-footer">
        <div className="bt-footer-inner">
          <div className="bt-brand-wrap">
            <BrandMark width={20} height={20} />
            <span style={{ fontWeight: 600, color: 'var(--bt-text)' }}>BARBETHEUS</span>
            <span>· Plataforma de gestión para barberías</span>
          </div>
          <div className="bt-row">
            <a href="#funciones" className="bt-link">
              Funciones
            </a>
            <a href="#planes" className="bt-link">
              Planes
            </a>
            <Link href="/onboarding" className="bt-link">
              Crear Barbería
            </Link>
            <Link href="/login" className="bt-link">
              Iniciar sesión
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
