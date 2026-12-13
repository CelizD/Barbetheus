'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { LiveOperations } from './LiveOperations';
import { GrowthWorkspace } from './GrowthWorkspace';
import { OwnerSettings } from './OwnerSettings';
import type { BranchRecord } from '@/modules/core/application/branch-service';
import { Badge } from '@/ui/components/Badge';
import { clearActiveSession, loadActiveSession, saveActiveSession } from '@/ui/auth/session-store';
import {
  BellIcon,
  BoxIcon,
  BrandMark,
  CalendarIcon,
  CashIcon,
  ChartIcon,
  GiftIcon,
  MessageIcon,
  PercentIcon,
  ScissorsIcon,
  SettingsIcon,
  UsersIcon,
} from '@/ui/components/Icons';
import { callBarbetheusApi, formatMinorMoney, type AdminSessionCredentials } from './api-client';
import { getAdminCopy, type AdminSectionId } from './copy';
import { MobileBottomNav } from '@/ui/components/MobileBottomNav';

interface AppointmentRow {
  readonly id: string;
  readonly timeLabel: string;
  readonly customerName: string;
  readonly serviceName: string;
  readonly resourceName: string;
  readonly status: string;
  readonly version: number;
}

interface ReportSnapshot {
  readonly currency: 'MXN' | 'USD';
  readonly timeZone: string;
  readonly status: 'final' | 'provisional';
  readonly accountingSource: string;
  readonly asOfUtc: string;
  readonly grossSalesMinor: number;
  readonly refundsMinor: number;
  readonly netSalesMinor: number;
  readonly commissionMinor: number;
  readonly marginMinor: number;
  readonly ledgerReconciled: boolean;
  readonly occupancyPercent: string;
}

interface AssistantReply {
  readonly refused: boolean;
  readonly answer: string;
  readonly citations: readonly {
    readonly source: string;
    readonly timeZone: string;
    readonly status: string;
  }[];
}

export interface AdminConsoleProps {
  readonly initialLocale?: 'es' | 'en';
  readonly fetchImpl?: typeof fetch;
}

export function AdminConsole({ initialLocale = 'es', fetchImpl }: AdminConsoleProps) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const [activeSection, setActiveSection] = useState<AdminSectionId>('agenda');
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('section') === 'settings')
      setActiveSection('settings');
  }, []);
  const [branchName, setBranchName] = useState('');
  const [timeZone, setTimeZone] = useState('America/Mexico_City');
  const [branches, setBranches] = useState<readonly BranchRecord[]>([]);
  const [branchId, setBranchId] = useState('');
  const [access, setAccess] = useState<'loading' | 'signed-out' | 'security' | 'error' | 'ready'>(
    'loading',
  );
  const [retry, setRetry] = useState(0);
  const [agendaLoading, setAgendaLoading] = useState(true);
  const [agendaError, setAgendaError] = useState(false);
  const [accountName, setAccountName] = useState('');
  const [accountRole, setAccountRole] = useState('owner');
  const [loggingOut, setLoggingOut] = useState(false);

  // Optional live API session kept strictly in React memory (never persisted)
  const [liveSession, setLiveSession] = useState<AdminSessionCredentials | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'warning' | 'danger';
    text: string;
  } | null>(null);

  const [appointments, setAppointments] = useState<readonly AppointmentRow[]>([]);
  const [report, setReport] = useState<ReportSnapshot>({
    currency: 'MXN',
    timeZone: 'UTC',
    status: 'provisional',
    accountingSource: '',
    asOfUtc: '',
    grossSalesMinor: 0,
    refundsMinor: 0,
    netSalesMinor: 0,
    commissionMinor: 0,
    marginMinor: 0,
    ledgerReconciled: false,
    occupancyPercent: '—',
  });
  const [reportLoaded, setReportLoaded] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [assistantReply, setAssistantReply] = useState<AssistantReply | null>(null);

  const t = getAdminCopy(locale);

  const [activeShopMeta, setActiveShopMeta] = useState<{
    readonly businessName?: string;
    readonly slug?: string;
  }>({});

  useEffect(() => {
    const stored = loadActiveSession();
    if (!stored) {
      setAccess('signed-out');
      return;
    }
    let canceled = false;
    setAccess('loading');
    setLiveSession(null);
    const creds: AdminSessionCredentials = {
      tenantId: stored.tenantId,
      ...(stored.bearerToken ? { bearerToken: stored.bearerToken } : {}),
    };
    const options = {
      method: 'GET' as const,
      session: creds,
      locale,
      ...(fetchImpl ? { fetchImpl } : {}),
    };
    void (async () => {
      const me = await callBarbetheusApi<{ role: string; tenantId: string; mfaVerified: boolean }>({
        ...options,
        path: '/iam/me',
      });
      if (canceled) return;
      if (
        !me.ok ||
        me.data?.tenantId !== stored.tenantId ||
        !['owner', 'admin', 'manager'].includes(me.data?.role ?? '')
      ) {
        setAccess(me.status === 401 || me.status === 403 || me.ok ? 'signed-out' : 'error');
        return;
      }
      if (me.data.role === 'owner' && !me.data.mfaVerified) {
        setAccess('security');
        return;
      }
      const result = await callBarbetheusApi<readonly BranchRecord[]>({
        ...options,
        path: '/branches',
      });
      if (canceled) return;
      if (!result.ok || !Array.isArray(result.data)) {
        setAccess(result.errorCode === 'MFA_REQUIRED' ? 'security' : 'error');
        return;
      }
      const active = result.data.filter(
        (b) => b.status === 'active' && b.tenantId === stored.tenantId,
      );
      const selected = active.find((b) => b.id === stored.branchId) ?? active[0];
      setBranches(active);
      setBranchId(selected?.id ?? '');
      setBranchName(selected?.name ?? '');
      setTimeZone(selected?.timeZone ?? 'UTC');
      setActiveShopMeta({
        ...(stored.businessName ? { businessName: stored.businessName } : {}),
        ...(stored.slug ? { slug: stored.slug } : {}),
      });
      setAccountName(stored.displayName ?? '');
      setAccountRole(me.data.role);
      setLiveSession({ ...creds, ...(selected ? { branchId: selected.id } : {}) });
      setAccess('ready');
    })();
    return () => {
      canceled = true;
    };
  }, [fetchImpl, locale, retry]);

  useEffect(() => {
    if (!liveSession) return;
    if (!branchId) {
      setAppointments([]);
      setAgendaLoading(false);
      setAgendaError(false);
      return;
    }
    let canceled = false;
    setAgendaLoading(true);
    setAgendaError(false);
    setAppointments([]);
    void callBarbetheusApi<{
      appointments: readonly {
        id: string;
        startAt: string;
        customerName: string;
        serviceName?: string;
        resourceName?: string;
        status: string;
        version: number;
      }[];
    }>({
      path: `/appointments?branchId=${encodeURIComponent(branchId)}`,
      method: 'GET',
      session: liveSession,
      locale,
      ...(fetchImpl ? { fetchImpl } : {}),
    }).then((res) => {
      if (canceled) return;
      if (res.ok && Array.isArray(res.data?.appointments)) {
        setAppointments(
          res.data.appointments.map((a) => ({
            id: a.id,
            timeLabel: new Intl.DateTimeFormat(locale === 'es' ? 'es-MX' : 'en-US', {
              timeZone,
              dateStyle: 'short',
              timeStyle: 'short',
            }).format(new Date(a.startAt)),
            customerName: a.customerName,
            serviceName: a.serviceName ?? '—',
            resourceName: a.resourceName ?? '—',
            status: a.status,
            version: a.version,
          })),
        );
      } else setAgendaError(true);
      setAgendaLoading(false);
    });
    return () => {
      canceled = true;
    };
  }, [liveSession, branchId, fetchImpl, locale, timeZone]);

  function selectBranch(id: string) {
    const branch = branches.find((item) => item.id === id);
    if (!branch || !liveSession) return;
    setAgendaLoading(true);
    setAppointments([]);
    setReportLoaded(false);
    setBranchId(branch.id);
    setBranchName(branch.name);
    setTimeZone(branch.timeZone);
    setLiveSession({ ...liveSession, branchId: branch.id });
    const stored = loadActiveSession();
    if (stored) saveActiveSession({ ...stored, branchId: branch.id, branchName: branch.name });
  }

  async function handleCheckIn(appt: AppointmentRow) {
    if (!liveSession) return;
    {
      const res = await callBarbetheusApi<{
        results: readonly { outcome: string; serverVersion: number | null }[];
      }>({
        path: '/sync/push',
        method: 'POST',
        session: liveSession,
        locale,
        ...(fetchImpl ? { fetchImpl } : {}),
        body: {
          commands: [
            {
              operationId: crypto.randomUUID(),
              type: 'appointment.check_in',
              entityId: appt.id,
              baseVersion: appt.version,
              payload: {},
              deviceId: crypto.randomUUID(),
              createdAt: new Date().toISOString(),
            },
          ],
        },
      });
      const outcome = res.data?.results?.[0];
      if (!res.ok || !outcome || !['accepted', 'already_applied'].includes(outcome.outcome)) {
        setFeedback({
          tone: 'danger',
          text:
            locale === 'es'
              ? 'No se pudo registrar la llegada. Actualiza la agenda.'
              : 'Could not check in. Refresh the agenda.',
        });
        return;
      }
    }
    setAppointments((prev) =>
      prev.map((a) =>
        a.id === appt.id ? { ...a, status: 'checked_in', version: a.version + 1 } : a,
      ),
    );
    setFeedback({ tone: 'success', text: t.agenda.checkedInMsg });
  }

  async function handleCancelAppointment(appt: AppointmentRow) {
    if (liveSession) {
      const res = await callBarbetheusApi({
        path: `/appointments/${appt.id}/cancel`,
        method: 'POST',
        session: liveSession,
        locale,
        ...(fetchImpl ? { fetchImpl } : {}),
        body: { reason: 'admin_console_cancel', expectedVersion: appt.version },
      });
      if (!res.ok) {
        setFeedback({ tone: 'danger', text: `${res.errorCode}: ${res.errorMessage}` });
        return;
      }
    }
    setAppointments((prev) =>
      prev.map((a) =>
        a.id === appt.id ? { ...a, status: 'cancelled', version: a.version + 1 } : a,
      ),
    );
    setFeedback({ tone: 'warning', text: t.agenda.cancelledMsg });
  }

  async function handleRefreshReports() {
    if (liveSession) {
      const from = new Date(Date.now() - 86_400_000 * 30).toISOString();
      const to = new Date().toISOString();
      const res = await callBarbetheusApi<{
        meta: {
          timeZone: string;
          currency: 'MXN' | 'USD';
          status: 'final' | 'provisional';
          asOfUtc: string;
          accountingSource: string;
        };
        summary: {
          grossSalesMinor: number;
          refundsMinor: number;
          netSalesMinor: number;
          commissionMinor: number;
          estimatedOperatingMarginMinor: number;
          ledgerReconciled: boolean;
        };
      }>({
        path: `/reports?type=sales_and_profitability&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&timeZone=${encodeURIComponent(timeZone)}&currency=${branches.find((branch) => branch.id === branchId)?.currency ?? 'MXN'}${branchId ? '&branchId=' + encodeURIComponent(branchId) : ''}`,
        method: 'GET',
        session: liveSession,
        locale,
        ...(fetchImpl ? { fetchImpl } : {}),
      });
      if (res.ok && res.data) {
        setReportLoaded(true);
        setReport({
          currency: res.data.meta.currency,
          timeZone: res.data.meta.timeZone,
          status: res.data.meta.status,
          accountingSource: res.data.meta.accountingSource,
          asOfUtc: res.data.meta.asOfUtc,
          grossSalesMinor: res.data.summary.grossSalesMinor,
          refundsMinor: res.data.summary.refundsMinor,
          netSalesMinor: res.data.summary.netSalesMinor,
          commissionMinor: res.data.summary.commissionMinor,
          marginMinor: res.data.summary.estimatedOperatingMarginMinor,
          ledgerReconciled: res.data.summary.ledgerReconciled,
          occupancyPercent: report.occupancyPercent,
        });
        setFeedback({ tone: 'success', text: t.reports.reconciledOk });
        return;
      }
      setFeedback({ tone: 'danger', text: `${res.errorCode}: ${res.errorMessage}` });
      return;
    }
  }

  async function handleExportCsv() {
    if (liveSession) {
      const res = await callBarbetheusApi({
        path: '/exports',
        method: 'POST',
        session: liveSession,
        locale,
        ...(fetchImpl ? { fetchImpl } : {}),
        body: {
          type: 'sales_and_profitability',
          from: new Date(Date.now() - 86_400_000 * 30).toISOString(),
          to: new Date().toISOString(),
          timeZone,
          currency: report.currency,
        },
      });
      if (!res.ok) {
        setFeedback({ tone: 'danger', text: `${res.errorCode}: ${res.errorMessage}` });
        return;
      }
    }
    setFeedback({ tone: 'success', text: t.reports.exportDone });
  }

  async function handleAskAssistant(queryText: string) {
    const trimmed = queryText.trim();
    if (trimmed.length < 3) return;
    setPrompt(trimmed);

    if (liveSession) {
      const res = await callBarbetheusApi<AssistantReply>({
        path: '/assistant/query',
        method: 'POST',
        session: liveSession,
        locale,
        ...(fetchImpl ? { fetchImpl } : {}),
        body: {
          prompt: trimmed,
          from: new Date(Date.now() - 86_400_000 * 30).toISOString(),
          to: new Date().toISOString(),
          timeZone,
          currency: report.currency,
          locale,
        },
      });
      if (res.ok && res.data) {
        setAssistantReply(res.data);
        return;
      }
      setFeedback({ tone: 'danger', text: `${res.errorCode}: ${res.errorMessage}` });
      return;
    }
  }

  const sections: readonly AdminSectionId[] = [
    'agenda',
    'pos',
    'crm',
    'catalog',
    'commissions',
    'inventory',
    'marketing',
    'growth',
    'messaging',
    'reports',
    'assistant',
    'settings',
  ];

  const sectionIcons: Record<AdminSectionId, typeof CalendarIcon> = {
    agenda: CalendarIcon,
    pos: CashIcon,
    crm: UsersIcon,
    catalog: ScissorsIcon,
    commissions: PercentIcon,
    inventory: BoxIcon,
    marketing: GiftIcon,
    growth: ChartIcon,
    messaging: BellIcon,
    reports: ChartIcon,
    assistant: MessageIcon,
    settings: SettingsIcon,
  };

  if (access !== 'ready') {
    const es = locale === 'es';
    return (
      <main id="main-content" className="bt-owner-access">
        <div className="bt-card bt-stack">
          <div className="bt-brand-wrap">
            <BrandMark width={28} height={28} />
            <strong>BARBETHEUS</strong>
          </div>
          <h1>
            {access === 'loading'
              ? es
                ? 'Preparando tu espacio…'
                : 'Preparing your workspace…'
              : access === 'security'
                ? es
                  ? 'Protege tu cuenta'
                  : 'Protect your account'
                : access === 'signed-out'
                  ? es
                    ? 'Accede a tu barbería'
                    : 'Access your barbershop'
                  : es
                    ? 'No pudimos cargar tu barbería'
                    : 'Could not load your barbershop'}
          </h1>
          <p>
            {access === 'loading'
              ? es
                ? 'Estamos recuperando tus datos.'
                : 'Retrieving your data.'
              : access === 'security'
                ? es
                  ? 'Activa la verificación en dos pasos para acceder al panel del dueño.'
                  : 'Enable two-step verification to access your owner workspace.'
                : access === 'signed-out'
                  ? es
                    ? 'Inicia sesión con tu cuenta de propietario.'
                    : 'Sign in with your owner account.'
                  : es
                    ? 'Inténtalo de nuevo en unos momentos.'
                    : 'Try again in a moment.'}
          </p>
          {access === 'security' && (
            <Link href="/security" className="bt-btn bt-btn-primary">
              {es ? 'Configurar seguridad' : 'Set up security'}
            </Link>
          )}
          {access === 'signed-out' && (
            <Link href="/login" className="bt-btn bt-btn-primary">
              {es ? 'Iniciar sesión' : 'Sign in'}
            </Link>
          )}
          {access === 'error' && (
            <button
              className="bt-btn bt-btn-primary"
              type="button"
              onClick={() => setRetry((v) => v + 1)}
            >
              {es ? 'Reintentar' : 'Retry'}
            </button>
          )}
        </div>
      </main>
    );
  }

  return (
    <div className="bt-admin-layout bt-owner-layout">
      <aside className="bt-sidebar" aria-label={t.navLabel}>
        <div>
          <div className="bt-brand-wrap" style={{ padding: '0 10px' }}>
            <BrandMark width={22} height={22} />
            <p className="bt-sidebar-brand" style={{ padding: 0 }}>
              BARBETHEUS
            </p>
          </div>
          <p className="bt-sidebar-sub">{locale === 'es' ? 'Panel del dueño' : 'Owner console'}</p>
          {
            <div className="bt-owner-sidebar-shop">
              <span className="bt-owner-avatar">
                {(activeShopMeta.businessName || branchName || 'B').slice(0, 1).toUpperCase()}
              </span>
              <div>
                <strong>{activeShopMeta.businessName || branchName || 'Barbetheus'}</strong>
                <small>{locale === 'es' ? 'Mi barbería' : 'My barbershop'}</small>
              </div>
            </div>
          }
        </div>

        <nav aria-label={t.navLabel}>
          <ul className="bt-nav-list">
            {sections
              .filter((id) => accountRole === 'owner' || (id !== 'settings' && id !== 'growth'))
              .map((sectionId) => {
                const NavIcon = sectionIcons[sectionId];
                return (
                  <li key={sectionId}>
                    <button
                      type="button"
                      className="bt-nav-btn"
                      aria-current={activeSection === sectionId ? 'page' : undefined}
                      onClick={() => {
                        setActiveSection(sectionId);
                        setFeedback(null);
                      }}
                    >
                      <span className="bt-row" style={{ gap: '10px' }}>
                        <NavIcon width={16} height={16} />
                        <span>{t.nav[sectionId]}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
          </ul>
        </nav>
      </aside>

      <div className="bt-admin-main">
        <header className="bt-context-bar">
          <div className="bt-context-group">
            {branches.length > 1 ? (
              <label className="bt-field bt-owner-location">
                <span className="bt-label">{t.branchLabel}</span>
                <select
                  className="bt-select"
                  value={branchId}
                  onChange={(e) => selectBranch(e.target.value)}
                >
                  {branches.map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <div className="bt-owner-location">
                <span>{locale === 'es' ? 'Tu barbería' : 'Your barbershop'}</span>
                <strong>
                  {branchName || (locale === 'es' ? 'Sin ubicación activa' : 'No active location')}
                </strong>
              </div>
            )}
          </div>

          <div className="bt-context-group">
            {accountRole === 'owner' && (
              <button
                className="bt-btn"
                onClick={() => setActiveSection('growth')}
                aria-label={locale === 'es' ? 'Centro de avisos' : 'Notification center'}
              >
                <BellIcon width={18} height={18} />
              </button>
            )}
            <button
              type="button"
              className="bt-btn"
              onClick={() => setLocale((prev) => (prev === 'es' ? 'en' : 'es'))}
            >
              {locale === 'es' ? 'EN' : 'ES'}
            </button>
            {accountName && <span className="bt-owner-account">{accountName}</span>}
            {liveSession ? (
              <button
                type="button"
                className="bt-btn"
                disabled={loggingOut}
                onClick={async () => {
                  setLoggingOut(true);
                  const result = await callBarbetheusApi({
                    path: '/iam/logout',
                    method: 'POST',
                    session: liveSession,
                    locale,
                    ...(fetchImpl ? { fetchImpl } : {}),
                  });
                  setLoggingOut(false);
                  if (!result.ok && result.status !== 401) {
                    setFeedback({
                      tone: 'danger',
                      text:
                        locale === 'es'
                          ? 'No se pudo cerrar la sesión. Intenta de nuevo.'
                          : 'Could not sign out. Try again.',
                    });
                    return;
                  }
                  clearActiveSession();
                  setLiveSession(null);
                  setAccess('signed-out');
                }}
              >
                {t.disconnectBtn}
              </button>
            ) : null}
          </div>
        </header>

        <main id="main-content" className="bt-admin-content">
          {feedback && (
            <div
              role={feedback.tone === 'danger' ? 'alert' : 'status'}
              className="bt-status-box"
              style={{ marginBottom: '24px' }}
            >
              <Badge tone={feedback.tone}>
                {feedback.tone === 'success'
                  ? 'OK'
                  : feedback.tone === 'warning'
                    ? 'AVISO'
                    : 'ERROR'}
              </Badge>
              <span>{feedback.text}</span>
            </div>
          )}

          {activeSection === 'agenda' && (
            <section aria-labelledby="live-agenda-heading" className="bt-stack">
              <header className="bt-owner-page-heading">
                <h1 id="live-agenda-heading">{t.agenda.title}</h1>
                <p>
                  {locale === 'es'
                    ? 'Consulta las citas de tu ubicación.'
                    : 'View appointments at your location.'}
                </p>
              </header>
              {agendaLoading && (
                <p role="status">{locale === 'es' ? 'Cargando citas…' : 'Loading appointments…'}</p>
              )}
              {agendaError && (
                <p role="alert">
                  {locale === 'es'
                    ? 'No pudimos consultar las citas.'
                    : 'Could not load appointments.'}
                </p>
              )}
              {!agendaLoading && !agendaError && (
                <div className="bt-card bt-stack">
                  <div className="bt-owner-card-head">
                    <span className="bt-owner-icon">
                      <CalendarIcon />
                    </span>
                    <div>
                      <h2>{locale === 'es' ? 'Reservaciones' : 'Bookings'}</h2>
                      <p>
                        {appointments.length}{' '}
                        {locale === 'es' ? 'citas registradas' : 'recorded appointments'}
                      </p>
                    </div>
                  </div>
                  {appointments.length === 0 ? (
                    <div className="bt-owner-empty">
                      <CalendarIcon width={36} height={36} />
                      <h3>{locale === 'es' ? 'Aún no tienes citas' : 'No appointments yet'}</h3>
                      <p>
                        {locale === 'es'
                          ? 'Las reservaciones de tu barbería aparecerán aquí.'
                          : 'Bookings at your barbershop will appear here.'}
                      </p>
                      {activeShopMeta.slug && (
                        <Link
                          className="bt-btn bt-btn-primary"
                          href={`/book/${activeShopMeta.slug}`}
                        >
                          {locale === 'es' ? 'Abrir portal de reservas' : 'Open booking portal'}
                        </Link>
                      )}
                    </div>
                  ) : (
                    <div className="bt-table-wrap">
                      <table className="bt-table">
                        <thead>
                          <tr>
                            <th>{t.agenda.colTime}</th>
                            <th>{t.agenda.colClient}</th>
                            <th>{t.agenda.colStatus}</th>
                            <th>{t.agenda.colAction}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {appointments.map((appt) => (
                            <tr key={appt.id}>
                              <td>{appt.timeLabel}</td>
                              <td>{appt.customerName}</td>
                              <td>
                                {(locale === 'es'
                                  ? {
                                      hold: 'Apartada',
                                      pending: 'Pendiente',
                                      confirmed: 'Confirmada',
                                      checked_in: 'Llegó',
                                      in_service: 'En servicio',
                                      completed: 'Completada',
                                      cancelled: 'Cancelada',
                                      no_show: 'No asistió',
                                      expired: 'Vencida',
                                    }
                                  : ({
                                      hold: 'Held',
                                      pending: 'Pending',
                                      confirmed: 'Confirmed',
                                      checked_in: 'Checked in',
                                      in_service: 'In service',
                                      completed: 'Completed',
                                      cancelled: 'Canceled',
                                      no_show: 'No show',
                                      expired: 'Expired',
                                    } as Record<string, string>))[appt.status] ?? appt.status}
                              </td>
                              <td>
                                <div className="bt-row">
                                  {appt.status === 'confirmed' && (
                                    <button
                                      className="bt-btn"
                                      type="button"
                                      onClick={() => void handleCheckIn(appt)}
                                    >
                                      {t.agenda.checkIn}
                                    </button>
                                  )}
                                  {['hold', 'pending', 'confirmed', 'checked_in'].includes(
                                    appt.status,
                                  ) && (
                                    <button
                                      className="bt-btn"
                                      type="button"
                                      onClick={() => void handleCancelAppointment(appt)}
                                    >
                                      {t.agenda.cancel}
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {activeSection === 'reports' && (
            <section aria-labelledby="reports-heading">
              <div className="bt-panel-header">
                <div>
                  <h1 id="reports-heading" className="bt-panel-title">
                    {t.reports.title}
                  </h1>
                  <p className="bt-panel-subtitle">{t.reports.subtitle}</p>
                </div>
                <div className="bt-row">
                  <button
                    type="button"
                    className="bt-btn"
                    onClick={() => void handleRefreshReports()}
                  >
                    {t.reports.refreshBtn}
                  </button>
                  <button
                    type="button"
                    className="bt-btn bt-btn-primary"
                    onClick={() => void handleExportCsv()}
                  >
                    {t.reports.exportBtn}
                  </button>
                </div>
              </div>

              {!reportLoaded ? (
                <div className="bt-card bt-owner-empty">
                  <ChartIcon width={32} height={32} />
                  <p>
                    {locale === 'es'
                      ? 'Consulta los datos del periodo con Actualizar KPIs.'
                      : 'Load the period’s data with Refresh KPIs.'}
                  </p>
                </div>
              ) : (
                <div>
                  {' '}
                  <div className="bt-row" style={{ marginBottom: '16px' }}>
                    <Badge tone={report.ledgerReconciled ? 'success' : 'warning'}>
                      {report.ledgerReconciled ? t.reports.reconciledOk : t.reports.reconciledWarn}
                    </Badge>
                    <Badge tone="neutral">
                      {t.reports.statusLabel}: {report.status}
                    </Badge>
                    <Badge tone="neutral">
                      {t.reports.sourceLabel}: {report.accountingSource}
                    </Badge>
                  </div>
                  <div className="bt-table-wrap">
                    <table className="bt-table">
                      <tbody>
                        <tr>
                          <td>{t.reports.grossSales}</td>
                          <td className="bt-num">
                            {formatMinorMoney(report.grossSalesMinor, report.currency, locale)}
                          </td>
                        </tr>
                        <tr>
                          <td>{t.reports.refunds}</td>
                          <td className="bt-num">
                            {formatMinorMoney(report.refundsMinor, report.currency, locale)}
                          </td>
                        </tr>
                        <tr>
                          <td>
                            <strong>{t.reports.netSales}</strong>
                          </td>
                          <td className="bt-num">
                            <strong>
                              {formatMinorMoney(report.netSalesMinor, report.currency, locale)}
                            </strong>
                          </td>
                        </tr>
                        <tr>
                          <td>{t.reports.commissions}</td>
                          <td className="bt-num">
                            {formatMinorMoney(report.commissionMinor, report.currency, locale)}
                          </td>
                        </tr>
                        <tr>
                          <td>{t.reports.margin}</td>
                          <td className="bt-num">
                            {formatMinorMoney(report.marginMinor, report.currency, locale)}
                          </td>
                        </tr>
                        <tr>
                          <td>{t.reports.occupancy}</td>
                          <td className="bt-num">{report.occupancyPercent}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>
          )}

          {activeSection === 'assistant' && (
            <section aria-labelledby="assistant-heading">
              <div className="bt-panel-header">
                <div>
                  <h1 id="assistant-heading" className="bt-panel-title">
                    {t.assistant.title}
                  </h1>
                  <p className="bt-panel-subtitle">{t.assistant.subtitle}</p>
                </div>
                <Badge tone="neutral">{t.assistant.badgeReadOnly}</Badge>
              </div>

              <div className="bt-card bt-stack">
                <div className="bt-row">
                  <button
                    type="button"
                    className="bt-btn"
                    onClick={() => void handleAskAssistant(t.assistant.sampleSales)}
                  >
                    {t.assistant.sampleSales}
                  </button>
                  <button
                    type="button"
                    className="bt-btn"
                    onClick={() => void handleAskAssistant(t.assistant.sampleOccupancy)}
                  >
                    {t.assistant.sampleOccupancy}
                  </button>
                  <button
                    type="button"
                    className="bt-btn"
                    onClick={() => void handleAskAssistant(t.assistant.sampleBlocked)}
                  >
                    {t.assistant.sampleBlocked}
                  </button>
                </div>

                <form
                  className="bt-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleAskAssistant(prompt);
                  }}
                >
                  <label className="bt-field" style={{ flex: 1 }}>
                    <span className="bt-label">{t.assistant.promptLabel}</span>
                    <input
                      className="bt-input"
                      value={prompt}
                      onChange={(e) => setPrompt(e.target.value)}
                      placeholder={t.assistant.promptPlaceholder}
                    />
                  </label>
                  <button
                    type="submit"
                    className="bt-btn bt-btn-primary"
                    style={{ alignSelf: 'flex-end' }}
                  >
                    {t.assistant.askBtn}
                  </button>
                </form>

                {assistantReply && (
                  <div
                    role={assistantReply.refused ? 'alert' : 'status'}
                    className="bt-card"
                    style={{ background: 'var(--bt-surface-elevated)' }}
                  >
                    <div className="bt-row" style={{ marginBottom: '8px' }}>
                      <Badge tone={assistantReply.refused ? 'danger' : 'success'}>
                        {assistantReply.refused ? 'BR-071' : t.assistant.badgeReadOnly}
                      </Badge>
                    </div>
                    <p style={{ margin: 0 }}>{assistantReply.answer}</p>
                    {assistantReply.citations.length > 0 && (
                      <div className="bt-citation">
                        <strong>{t.assistant.citationsTitle}:</strong>{' '}
                        {assistantReply.citations
                          .map((c) => `${c.source} (${c.timeZone}, ${c.status})`)
                          .join(' · ')}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}

          {activeSection === 'growth' && accountRole === 'owner' && liveSession && (
            <GrowthWorkspace
              key={branchId}
              session={liveSession}
              branchId={branchId}
              locale={locale}
              onNavigate={setActiveSection}
              {...(fetchImpl ? { fetchImpl } : {})}
            />
          )}
          {activeSection === 'settings' && accountRole === 'owner' && liveSession && (
            <OwnerSettings
              onSaved={(profile) => {
                setActiveShopMeta({ businessName: profile.displayName, slug: profile.slug });
                const stored = loadActiveSession();
                if (stored) saveActiveSession({ ...stored, businessName: profile.displayName });
              }}
              session={liveSession}
              locale={locale}
              {...(fetchImpl ? { fetchImpl } : {})}
            />
          )}
          {liveSession &&
            [
              'crm',
              'catalog',
              'pos',
              'inventory',
              'commissions',
              'marketing',
              'messaging',
            ].includes(activeSection) && (
              <LiveOperations
                key={`${activeSection}:${branchId}`}
                section={activeSection}
                session={liveSession}
                branchId={branchId}
                currency={branches.find((b) => b.id === branchId)?.currency ?? 'MXN'}
                locale={locale}
                role={accountRole}
                {...(fetchImpl ? { fetchImpl } : {})}
              />
            )}
        </main>
      </div>
      <MobileBottomNav activeRoute="admin" locale={locale} />
    </div>
  );
}
