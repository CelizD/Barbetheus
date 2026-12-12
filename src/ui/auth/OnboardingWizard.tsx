'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Badge } from '@/ui/components/Badge';
import { MfaStep } from './MfaStep';

interface ProvisionedWorkspace {
  readonly tenantId: string;
  readonly slug: string;
  readonly branchId: string;
  readonly serviceId: string;
  readonly sessionToken?: string;
  readonly publicPortalPath: string;
  readonly adminConsolePath: string;
  readonly mfaState?: 'enrollment_required';
}

const COPY = {
  es: {
    title: 'Alta rápida de Barbería',
    subtitle: 'Configura tu negocio, sucursal y primer servicio en 3 pasos.',
    langToggle: 'EN',
    stepLabels: ['1. Negocio', '2. Sucursal', '3. Primer servicio'],
    businessName: 'Nombre de la barbería',
    slug: 'Identificador público (slug)',
    ownerName: 'Nombre del propietario',
    branchName: 'Nombre de la sucursal',
    branchCode: 'Código de sucursal',
    timeZone: 'Zona horaria (IANA)',
    currency: 'Moneda',
    serviceName: 'Primer servicio',
    serviceDuration: 'Duración (minutos)',
    servicePrice: 'Precio (centavos / unidades menores)',
    nextBtn: 'Siguiente',
    backBtn: 'Anterior',
    submitBtn: 'Crear barbería',
    submitting: 'Creando espacio…',
    errorGeneric: 'No se pudo completar el alta. Verifica los campos.',
    doneTitle: '¡Tu barbería está lista!',
    doneSubtitle: 'Se crearon los roles RBAC, la sucursal, el portal público y tu primer servicio.',
    openAdmin: 'Ir a Consola Operativa',
    openPortal: 'Ver Portal Público',
    openLogin: 'Ir a Iniciar sesión',
  },
  en: {
    title: 'Barbershop Quick Onboarding',
    subtitle: 'Set up your business, branch, and first service in 3 steps.',
    langToggle: 'ES',
    stepLabels: ['1. Business', '2. Branch', '3. First service'],
    businessName: 'Barbershop name',
    slug: 'Public slug',
    ownerName: 'Owner full name',
    branchName: 'Branch name',
    branchCode: 'Branch code',
    timeZone: 'Time zone (IANA)',
    currency: 'Currency',
    serviceName: 'First service',
    serviceDuration: 'Duration (minutes)',
    servicePrice: 'Price (minor units / cents)',
    nextBtn: 'Next',
    backBtn: 'Back',
    submitBtn: 'Create barbershop',
    submitting: 'Provisioning workspace…',
    errorGeneric: 'Unable to complete onboarding. Check all fields.',
    doneTitle: 'Your barbershop is ready!',
    doneSubtitle: 'RBAC roles, first branch, public portal, and initial service are active.',
    openAdmin: 'Open Operations Console',
    openPortal: 'Open Public Portal',
    openLogin: 'Go to Sign in',
  },
} as const;

export function OnboardingWizard({
  initialLocale = 'es',
}: {
  readonly initialLocale?: 'es' | 'en';
}) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [businessName, setBusinessName] = useState('Barbería Central');
  const [slug, setSlug] = useState('barberia-central');
  const [ownerName, setOwnerName] = useState('Carlos Méndez');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [branchName, setBranchName] = useState('Sucursal Roma Norte');
  const [branchCode, setBranchCode] = useState('roma-norte');
  const [timeZone, setTimeZone] = useState('America/Mexico_City');
  const [currency, setCurrency] = useState<'MXN' | 'USD'>('MXN');
  const [firstServiceName, setFirstServiceName] = useState('Corte Clásico');
  const [firstServiceDurationMinutes, setFirstServiceDurationMinutes] = useState(45);
  const [firstServicePriceMinor, setFirstServicePriceMinor] = useState(35_000);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<ProvisionedWorkspace | null>(null);
  const [mfaDone, setMfaDone] = useState(false);

  const t = COPY[locale];

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);
    try {
      const response = await fetch('/api/v1/onboarding', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept-Language': locale,
        },
        body: JSON.stringify({
          businessName,
          slug,
          ownerName,
          ...(ownerEmail.trim() ? { ownerEmail: ownerEmail.trim() } : {}),
          ...(ownerPassword.length >= 10 ? { ownerPassword } : {}),
          branchName,
          branchCode,
          timeZone,
          currency,
          firstServiceName,
          firstServiceDurationMinutes,
          firstServicePriceMinor,
        }),
      });
      if (!response.ok) {
        setErrorMessage(t.errorGeneric);
        return;
      }
      const payload = (await response.json()) as { data?: ProvisionedWorkspace };
      if (!payload.data) {
        setErrorMessage(t.errorGeneric);
        return;
      }
      if (payload.data.sessionToken) {
        const { saveActiveSession } = await import('./session-store');
        saveActiveSession({
          tenantId: payload.data.tenantId,
          bearerToken: payload.data.sessionToken,
          branchId: payload.data.branchId,
          branchName,
          businessName,
          slug: payload.data.slug,
          displayName: ownerName,
          roleCode: 'owner',
        });
      }
      setResult(payload.data);
    } catch {
      setErrorMessage(t.errorGeneric);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="bt-shell">
      <header className="bt-header">
        <div>
          <h1 className="bt-brand">{t.title}</h1>
          <p className="bt-tagline">{t.subtitle}</p>
        </div>
        <div className="bt-row">
          <button
            type="button"
            className="bt-btn bt-btn-ghost"
            onClick={() => setLocale(locale === 'es' ? 'en' : 'es')}
          >
            {t.langToggle}
          </button>
          <Link href="/login" className="bt-btn bt-btn-ghost">
            {t.openLogin}
          </Link>
        </div>
      </header>

      <main id="main-content" className="bt-auth-container">
        <nav
          aria-label="Onboarding steps"
          className="bt-row"
          style={{ marginBottom: '1.25rem', justifyContent: 'center' }}
        >
          {t.stepLabels.map((label, index) => {
            const stepNum = (index + 1) as 1 | 2 | 3;
            return (
              <Badge key={label} tone={step === stepNum ? 'success' : 'neutral'}>
                {label}
              </Badge>
            );
          })}
        </nav>

        {errorMessage ? (
          <div role="alert" className="bt-alert">
            {errorMessage}
          </div>
        ) : null}

        {result ? (
          <section className="bt-auth-card" aria-live="polite">
            <h2 className="bt-section-title">{t.doneTitle}</h2>
            <p className="bt-tagline">{t.doneSubtitle}</p>
            {result.mfaState === 'enrollment_required' && result.sessionToken && !mfaDone ? (
              <MfaStep
                locale={locale}
                session={{ tenantId: result.tenantId, bearerToken: result.sessionToken }}
                mode="enroll"
                onVerified={() => setMfaDone(true)}
              />
            ) : (
              <div className="bt-row" style={{ marginTop: '1.25rem' }}>
                <Link href={result.adminConsolePath} className="bt-btn bt-btn-primary">
                  {t.openAdmin}
                </Link>
                <Link href={result.publicPortalPath} className="bt-btn bt-btn-ghost">
                  {t.openPortal}
                </Link>
              </div>
            )}
          </section>
        ) : (
          <form onSubmit={handleSubmit} className="bt-auth-card">
            {step === 1 ? (
              <div>
                <div className="bt-field">
                  <label htmlFor="ob-business" className="bt-label">
                    {t.businessName}
                  </label>
                  <input
                    id="ob-business"
                    type="text"
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    className="bt-input"
                  />
                </div>
                <div className="bt-field">
                  <label htmlFor="ob-slug" className="bt-label">
                    {t.slug}
                  </label>
                  <input
                    id="ob-slug"
                    type="text"
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    className="bt-input"
                  />
                </div>
                <div className="bt-field">
                  <label htmlFor="ob-owner" className="bt-label">
                    {t.ownerName}
                  </label>
                  <input
                    id="ob-owner"
                    type="text"
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    className="bt-input"
                  />
                </div>
                <div className="bt-field">
                  <label htmlFor="ob-email" className="bt-label">
                    {locale === 'es' ? 'Correo de acceso (dueño)' : 'Owner login email'}
                  </label>
                  <input
                    id="ob-email"
                    type="email"
                    value={ownerEmail}
                    onChange={(e) => setOwnerEmail(e.target.value)}
                    placeholder="dueno@tubarberia.com"
                    className="bt-input"
                  />
                </div>
                <div className="bt-field">
                  <label htmlFor="ob-password" className="bt-label">
                    {locale === 'es'
                      ? 'Contraseña (mín. 10 caracteres)'
                      : 'Password (min 10 chars)'}
                  </label>
                  <input
                    id="ob-password"
                    type="password"
                    value={ownerPassword}
                    onChange={(e) => setOwnerPassword(e.target.value)}
                    placeholder="••••••••"
                    className="bt-input"
                  />
                </div>
                <button
                  type="button"
                  className="bt-btn bt-btn-primary"
                  style={{ width: '100%' }}
                  onClick={() => setStep(2)}
                >
                  {t.nextBtn}
                </button>
              </div>
            ) : null}

            {step === 2 ? (
              <div>
                <div className="bt-field">
                  <label htmlFor="ob-branch" className="bt-label">
                    {t.branchName}
                  </label>
                  <input
                    id="ob-branch"
                    type="text"
                    value={branchName}
                    onChange={(e) => setBranchName(e.target.value)}
                    className="bt-input"
                  />
                </div>
                <div className="bt-field">
                  <label htmlFor="ob-branch-code" className="bt-label">
                    {t.branchCode}
                  </label>
                  <input
                    id="ob-branch-code"
                    type="text"
                    value={branchCode}
                    onChange={(e) => setBranchCode(e.target.value)}
                    className="bt-input"
                  />
                </div>
                <div className="bt-field">
                  <label htmlFor="ob-tz" className="bt-label">
                    {t.timeZone}
                  </label>
                  <input
                    id="ob-tz"
                    type="text"
                    value={timeZone}
                    onChange={(e) => setTimeZone(e.target.value)}
                    className="bt-input"
                  />
                </div>
                <div className="bt-field">
                  <label htmlFor="ob-currency" className="bt-label">
                    {t.currency}
                  </label>
                  <select
                    id="ob-currency"
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value as 'MXN' | 'USD')}
                    className="bt-select"
                  >
                    <option value="MXN">MXN</option>
                    <option value="USD">USD</option>
                  </select>
                </div>
                <div className="bt-row" style={{ justifyContent: 'space-between' }}>
                  <button type="button" className="bt-btn bt-btn-ghost" onClick={() => setStep(1)}>
                    {t.backBtn}
                  </button>
                  <button
                    type="button"
                    className="bt-btn bt-btn-primary"
                    onClick={() => setStep(3)}
                  >
                    {t.nextBtn}
                  </button>
                </div>
              </div>
            ) : null}

            {step === 3 ? (
              <div>
                <div className="bt-field">
                  <label htmlFor="ob-service" className="bt-label">
                    {t.serviceName}
                  </label>
                  <input
                    id="ob-service"
                    type="text"
                    value={firstServiceName}
                    onChange={(e) => setFirstServiceName(e.target.value)}
                    className="bt-input"
                  />
                </div>
                <div className="bt-field">
                  <label htmlFor="ob-duration" className="bt-label">
                    {t.serviceDuration}
                  </label>
                  <input
                    id="ob-duration"
                    type="number"
                    min={10}
                    max={240}
                    value={firstServiceDurationMinutes}
                    onChange={(e) => setFirstServiceDurationMinutes(Number(e.target.value))}
                    className="bt-input"
                  />
                </div>
                <div className="bt-field">
                  <label htmlFor="ob-price" className="bt-label">
                    {t.servicePrice}
                  </label>
                  <input
                    id="ob-price"
                    type="number"
                    min={0}
                    value={firstServicePriceMinor}
                    onChange={(e) => setFirstServicePriceMinor(Number(e.target.value))}
                    className="bt-input"
                  />
                </div>
                <div className="bt-row" style={{ justifyContent: 'space-between' }}>
                  <button type="button" className="bt-btn bt-btn-ghost" onClick={() => setStep(2)}>
                    {t.backBtn}
                  </button>
                  <button type="submit" className="bt-btn bt-btn-primary" disabled={submitting}>
                    {submitting ? t.submitting : t.submitBtn}
                  </button>
                </div>
              </div>
            ) : null}
          </form>
        )}
      </main>
    </div>
  );
}
