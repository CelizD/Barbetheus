'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Badge } from '@/ui/components/Badge';

interface TenantRow {
  readonly tenantId: string;
  readonly slug: string;
  readonly name: string;
  readonly status: string;
  readonly activeBranches: number;
  readonly planCode: string | null;
  readonly subscriptionStatus: string | null;
  readonly manualValidUntil?: string | null;
  readonly activeSupportGrants: number;
}

const DEMO_TENANTS: readonly TenantRow[] = [
  {
    tenantId: 'demo-tenant-1',
    slug: 'barberia-central',
    name: 'Barbería Central MX',
    status: 'active',
    activeBranches: 3,
    planCode: 'pro',
    subscriptionStatus: 'active',
    activeSupportGrants: 0,
  },
  {
    tenantId: 'demo-tenant-2',
    slug: 'norte-grooming',
    name: 'Norte Grooming Studio',
    status: 'active',
    activeBranches: 1,
    planCode: 'starter',
    subscriptionStatus: 'trialing',
    activeSupportGrants: 1,
  },
];

const COPY = {
  es: {
    title: 'Volantius Super-Admin',
    subtitle:
      'Gobierno multiempresa, suscripciones SaaS y soporte auditado (cero PII de clientes).',
    langToggle: 'EN',
    homeLink: 'Inicio',
    connectTitle: 'Conexión en vivo (volantius_support + MFA)',
    tokenLabel: 'Token de sesión volantius_support (solo en memoria)',
    tenantLabel: 'Tenant de contexto (UUID)',
    loadBtn: 'Cargar plataforma en vivo',
    loading: 'Cargando…',
    demoBadge: 'Vista demostrativa',
    liveBadge: 'Conectado a API en vivo',
    errorLoad: 'No se pudo consultar la plataforma. Verifica rol volantius_support y MFA.',
    tenantsHeading: 'Barberías registradas',
    colBusiness: 'Barbería',
    colPlan: 'Plan / Estado',
    colBranches: 'Sucursales',
    colGrants: 'Grants activos',
  },
  en: {
    title: 'Volantius Super-Admin',
    subtitle:
      'Multi-tenant governance, SaaS subscriptions, and audited support (zero customer PII).',
    langToggle: 'ES',
    homeLink: 'Home',
    connectTitle: 'Live connection (volantius_support + MFA)',
    tokenLabel: 'volantius_support session token (in-memory only)',
    tenantLabel: 'Context tenant (UUID)',
    loadBtn: 'Load live platform',
    loading: 'Loading…',
    demoBadge: 'Demo preview',
    liveBadge: 'Live API connected',
    errorLoad: 'Unable to load platform data. Verify volantius_support role and MFA.',
    tenantsHeading: 'Registered barbershops',
    colBusiness: 'Barbershop',
    colPlan: 'Plan / Status',
    colBranches: 'Branches',
    colGrants: 'Active grants',
  },
} as const;

export function SuperAdminConsole({
  initialLocale = 'es',
  mvpMode = false,
  demoMode = false,
}: {
  readonly initialLocale?: 'es' | 'en';
  readonly mvpMode?: boolean;
  readonly demoMode?: boolean;
}) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const [mode, setMode] = useState<'demo' | 'live'>('demo');
  const [token, setToken] = useState('');
  const [contextTenantId, setContextTenantId] = useState('');
  const [tenants, setTenants] = useState<readonly TenantRow[]>(demoMode ? DEMO_TENANTS : []);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [mutating, setMutating] = useState(false);

  const t = COPY[locale];

  async function handleLoadLive(event?: React.FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    setErrorMessage(null);
    setLoading(true);
    try {
      const res = await fetch('/api/v1/superadmin/tenants', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token.trim()}`,
          'X-Tenant-Id': contextTenantId.trim(),
          'Accept-Language': locale,
        },
        cache: 'no-store',
      });
      if (!res.ok) {
        if (!demoMode) {
          setMode('demo');
          setTenants([]);
        }
        setErrorMessage(t.errorLoad);
        return;
      }
      const payload = (await res.json()) as { data?: { items?: TenantRow[] } };
      setTenants(payload.data?.items ?? []);
      setMode('live');
    } catch {
      if (!demoMode) {
        setMode('demo');
        setTenants([]);
      }
      setErrorMessage(t.errorLoad);
    } finally {
      setLoading(false);
    }
  }

  async function submitAction(body: Record<string, unknown>): Promise<void> {
    setMutating(true);
    setNotice(null);
    setErrorMessage(null);
    try {
      const res = await fetch('/api/v1/superadmin/tenants', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token.trim()}`,
          'X-Tenant-Id': contextTenantId.trim(),
          'Content-Type': 'application/json',
          'Accept-Language': locale,
        },
        body: JSON.stringify(body),
        cache: 'no-store',
      });
      const payload = (await res.json()) as {
        data?: { delivery?: string };
        error?: { code?: string };
      };
      if (!res.ok) {
        setErrorMessage(
          locale === 'es'
            ? `Operación rechazada: ${payload.error?.code ?? res.status}. Verifica autorización y reautenticación.`
            : `Request denied: ${payload.error?.code ?? res.status}. Verify authorization and reauthentication.`,
        );
        return;
      }
      setNotice(
        payload.data?.delivery === 'failed'
          ? locale === 'es'
            ? 'Operación guardada; el correo falló. Reenvía la invitación desde la barbería.'
            : 'Operation saved; email failed. Resend the invitation from the shop.'
          : locale === 'es'
            ? 'Operación registrada correctamente.'
            : 'Operation saved successfully.',
      );
      await handleLoadLive();
    } catch {
      setErrorMessage(t.errorLoad);
    } finally {
      setMutating(false);
    }
  }

  function createShop(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const expiration = new Date(String(data.get('validUntil')));
    if (Number.isNaN(expiration.getTime())) return;
    void submitAction({
      action: 'create',
      businessName: String(data.get('businessName')),
      slug: String(data.get('slug')),
      ownerName: String(data.get('ownerName')),
      ownerEmail: String(data.get('ownerEmail')),
      branchName: String(data.get('branchName')),
      branchCode: 'principal',
      timeZone: String(data.get('timeZone')),
      currency: String(data.get('currency')),
      maxStaff: Number(data.get('maxStaff')),
      validUntil: expiration.toISOString(),
    });
  }

  return (
    <div className="bt-shell">
      <header className="bt-header">
        <div>
          <h1 className="bt-brand">{t.title}</h1>
          <p className="bt-tagline">{t.subtitle}</p>
        </div>
        <div className="bt-row">
          <Badge tone={mode === 'live' ? 'success' : 'neutral'}>
            {mode === 'live'
              ? t.liveBadge
              : !demoMode
                ? locale === 'es'
                  ? 'Sin conexión'
                  : 'Not connected'
                : t.demoBadge}
          </Badge>
          <button
            type="button"
            className="bt-btn bt-btn-ghost"
            onClick={() => setLocale(locale === 'es' ? 'en' : 'es')}
          >
            {t.langToggle}
          </button>
          <Link href="/" className="bt-btn bt-btn-ghost">
            {t.homeLink}
          </Link>
        </div>
      </header>

      <main id="main-content" className="bt-section">
        <form onSubmit={handleLoadLive} className="bt-card" aria-label={t.connectTitle}>
          <h2 className="bt-section-title">{t.connectTitle}</h2>
          <div className="bt-grid" style={{ marginBlock: '0.75rem' }}>
            <div className="bt-field">
              <label htmlFor="sa-token" className="bt-label">
                {t.tokenLabel}
              </label>
              <input
                id="sa-token"
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => {
                  setToken(e.target.value);
                  if (!demoMode) {
                    setMode('demo');
                    setTenants([]);
                  }
                }}
                className="bt-input"
              />
            </div>
            <div className="bt-field">
              <label htmlFor="sa-tenant" className="bt-label">
                {t.tenantLabel}
              </label>
              <input
                id="sa-tenant"
                type="text"
                value={contextTenantId}
                onChange={(e) => {
                  setContextTenantId(e.target.value);
                  if (!demoMode) {
                    setMode('demo');
                    setTenants([]);
                  }
                }}
                className="bt-input"
              />
            </div>
          </div>
          <button type="submit" className="bt-btn bt-btn-primary" disabled={loading}>
            {loading ? t.loading : t.loadBtn}
          </button>
        </form>

        {mvpMode && mode === 'live' && (
          <form className="bt-card bt-stack" onSubmit={createShop}>
            <h2 className="bt-section-title">
              {locale === 'es'
                ? 'Crear barbería e invitar al dueño'
                : 'Create shop and invite owner'}
            </h2>
            <div className="bt-grid">
              {[
                ['businessName', locale === 'es' ? 'Nombre de la barbería' : 'Shop name', 'text'],
                ['slug', 'Slug', 'text'],
                ['ownerName', locale === 'es' ? 'Nombre del dueño' : 'Owner name', 'text'],
                ['ownerEmail', locale === 'es' ? 'Correo del dueño' : 'Owner email', 'email'],
                [
                  'branchName',
                  locale === 'es' ? 'Nombre de la ubicación' : 'Location name',
                  'text',
                ],
                ['timeZone', locale === 'es' ? 'Zona horaria IANA' : 'IANA time zone', 'text'],
                [
                  'validUntil',
                  locale === 'es' ? 'Vigencia (hora local)' : 'Expiry (local time)',
                  'datetime-local',
                ],
              ].map(([name, label, type]) => (
                <label className="bt-field" key={name}>
                  <span className="bt-label">{label}</span>
                  <input
                    className="bt-input"
                    name={name}
                    type={type}
                    defaultValue={name === 'timeZone' ? 'America/Tijuana' : undefined}
                    required
                  />
                </label>
              ))}
              <label className="bt-field">
                <span className="bt-label">{locale === 'es' ? 'Moneda' : 'Currency'}</span>
                <select name="currency" className="bt-select" defaultValue="MXN">
                  <option value="MXN">MXN</option>
                  <option value="USD">USD</option>
                </select>
              </label>
              <label className="bt-field">
                <span className="bt-label">
                  {locale === 'es'
                    ? 'Límite de equipo (incluye dueño)'
                    : 'Staff limit (includes owner)'}
                </span>
                <input
                  name="maxStaff"
                  type="number"
                  min={1}
                  max={1000}
                  defaultValue={5}
                  className="bt-input"
                  required
                />
              </label>
            </div>
            <button type="submit" className="bt-btn bt-btn-primary" disabled={mutating}>
              {locale === 'es' ? 'Crear y enviar invitación' : 'Create and send invitation'}
            </button>
          </form>
        )}

        {notice && (
          <div role="status" className="bt-status-box">
            {notice}
          </div>
        )}

        {errorMessage ? (
          <div role="alert" className="bt-alert" style={{ marginTop: '1rem' }}>
            {errorMessage}
          </div>
        ) : null}

        <section className="bt-section" aria-labelledby="sa-tenants-heading">
          <h2 id="sa-tenants-heading" className="bt-section-title">
            {t.tenantsHeading} ({tenants.length})
          </h2>
          <div className="bt-grid">
            {tenants.map((row) => (
              <article key={row.tenantId} className="bt-card">
                <p className="bt-card-label">{row.slug}</p>
                <p className="bt-card-value">{row.name}</p>
                <p className="bt-tagline">
                  {t.colPlan}: {row.planCode ?? 'free'} · {row.subscriptionStatus ?? row.status}
                </p>
                <p className="bt-tagline">
                  {t.colBranches}: {row.activeBranches} · {t.colGrants}: {row.activeSupportGrants}
                </p>
              </article>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
