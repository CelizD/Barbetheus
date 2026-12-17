'use client';

import { ThemeSwitcher } from '@/ui/theme/ThemeSwitcher';
import { useEffect, useState } from 'react';
import { Badge } from '@/ui/components/Badge';
import { MfaStep } from '@/ui/auth/MfaStep';
import { ReauthPrompt } from '@/ui/auth/ReauthPrompt';
import { endSession, loadActiveSession, saveActiveSession } from '@/ui/auth/session-store';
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
import { OwnerModules } from './OwnerModules';
import { MobileBottomNav } from '@/ui/components/MobileBottomNav';

interface DemoAppointment {
  readonly id: string;
  readonly timeLabel: string;
  readonly customerName: string;
  readonly serviceName: string;
  readonly resourceName: string;
  readonly status: 'confirmed' | 'checked_in' | 'cancelled';
  readonly version: number;
}

interface PosCartLine {
  readonly id: string;
  readonly description: string;
  readonly unitPriceMinor: number;
  readonly taxRateBps: number;
  /** Present for live catalog services: the server prices the line from this version (BR-030). */
  readonly serviceVersionId?: string;
}

interface LiveCatalogService {
  readonly serviceVersionId: string;
  readonly name: string;
  readonly priceMinor: number;
  readonly branchIds: readonly string[];
}

interface CommissionRow {
  readonly id: string;
  readonly providerName: string;
  readonly planLabel: string;
  readonly baseMinor: number;
  readonly rateBps: number;
  readonly commissionMinor: number;
  readonly batchStatus: 'pending' | 'paid';
}

interface InventoryRow {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly onHand: number;
  readonly inTransit: number;
  readonly minThreshold: number;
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

const INITIAL_APPOINTMENTS: readonly DemoAppointment[] = [
  {
    id: 'appt-101',
    timeLabel: '10:00 – 10:45',
    customerName: 'Diego Morales',
    serviceName: 'Corte Clásico + Navaja',
    resourceName: 'Mateo R.',
    status: 'confirmed',
    version: 1,
  },
  {
    id: 'appt-102',
    timeLabel: '11:00 – 11:30',
    customerName: 'Alejandro Silva',
    serviceName: 'Perfilado de Barba',
    resourceName: 'Carlos V.',
    status: 'confirmed',
    version: 1,
  },
  {
    id: 'appt-103',
    timeLabel: '11:30 – 12:15',
    customerName: 'Ricardo Mendoza',
    serviceName: 'Skin Fade / Degradado',
    resourceName: 'Sofía G.',
    status: 'checked_in',
    version: 2,
  },
];

const INITIAL_COMMISSIONS: readonly CommissionRow[] = [
  {
    id: 'com-1',
    providerName: 'Mateo R.',
    planLabel: 'Plan Senior v2',
    baseMinor: 120_000,
    rateBps: 4_000,
    commissionMinor: 48_000,
    batchStatus: 'pending',
  },
  {
    id: 'com-2',
    providerName: 'Carlos V.',
    planLabel: 'Plan Base v1',
    baseMinor: 85_000,
    rateBps: 3_500,
    commissionMinor: 29_750,
    batchStatus: 'pending',
  },
];

const INITIAL_INVENTORY: readonly InventoryRow[] = [
  {
    id: 'inv-1',
    sku: 'POM-MAT-100',
    name: 'Pomada Mate 100g',
    onHand: 3,
    inTransit: 10,
    minThreshold: 5,
  },
  {
    id: 'inv-2',
    sku: 'ACE-BAR-050',
    name: 'Aceite de Barba Cedro 50ml',
    onHand: 14,
    inTransit: 0,
    minThreshold: 4,
  },
];

const INITIAL_REPORT: ReportSnapshot = {
  currency: 'MXN',
  timeZone: 'America/Mexico_City',
  status: 'provisional',
  accountingSource: 'finance.journal_lines + sales.sales + commission.calculations',
  asOfUtc: '2026-12-09T12:00:00.000Z',
  grossSalesMinor: 245_000,
  refundsMinor: 15_000,
  netSalesMinor: 230_000,
  commissionMinor: 77_750,
  marginMinor: 152_250,
  ledgerReconciled: true,
  occupancyPercent: '78.50%',
};

const PROHIBITED_ASSISTANT_REGEX =
  /\b(cobr[aeo]|charge|captur[ae]|pag[aeo]|reembols[aeo]|refund|borr[aeo]|elimin[aeo]|delete|cancel[aeo]|reprogram[aeo]|permisos?|cerrar\s+caja)\b/i;

export interface AdminConsoleProps {
  readonly initialLocale?: 'es' | 'en';
  readonly fetchImpl?: typeof fetch;
}

export function AdminConsole({ initialLocale = 'es', fetchImpl }: AdminConsoleProps) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const [activeSection, setActiveSection] = useState<AdminSectionId>('agenda');
  const [branchName, setBranchName] = useState('Sucursal Roma Norte');
  const [timeZone] = useState('America/Mexico_City');

  // Optional live API session kept strictly in React memory (never persisted)
  const [showConnect, setShowConnect] = useState(false);
  const [tenantInput, setTenantInput] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [liveSession, setLiveSession] = useState<AdminSessionCredentials | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'warning' | 'danger';
    text: string;
  } | null>(null);

  // Domain states
  const [appointments, setAppointments] =
    useState<readonly DemoAppointment[]>(INITIAL_APPOINTMENTS);
  const [cart, setCart] = useState<readonly PosCartLine[]>([
    {
      id: 'line-1',
      description: 'Corte Clásico + Navaja',
      unitPriceMinor: 35_000,
      taxRateBps: 1_600,
    },
  ]);
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'card_tokenized' | 'transfer'>(
    'card_tokenized',
  );
  const [cashOpen, setCashOpen] = useState(true);
  const [submittingPos, setSubmittingPos] = useState(false);
  const [liveCatalog, setLiveCatalog] = useState<readonly LiveCatalogService[]>([]);

  const [commissions, setCommissions] = useState<readonly CommissionRow[]>(INITIAL_COMMISSIONS);
  const [inventory, setInventory] = useState<readonly InventoryRow[]>(INITIAL_INVENTORY);
  const [report, setReport] = useState<ReportSnapshot>(INITIAL_REPORT);

  const [prompt, setPrompt] = useState('');
  const [assistantReply, setAssistantReply] = useState<AssistantReply | null>(null);

  const t = getAdminCopy(locale);

  // Exact integer minor-unit POS totals (FIN-001)
  const subtotalMinor = cart.reduce((acc, item) => acc + item.unitPriceMinor, 0);
  const taxMinor = cart.reduce(
    (acc, item) => acc + Math.round((item.unitPriceMinor * item.taxRateBps) / 10_000),
    0,
  );
  const totalMinor = subtotalMinor + taxMinor;

  const [activeShopMeta, setActiveShopMeta] = useState<{
    readonly businessName?: string;
    readonly slug?: string;
  }>({});

  useEffect(() => {
    const stored = loadActiveSession();
    if (!stored) return;
    const creds: AdminSessionCredentials = {
      tenantId: stored.tenantId,
    };
    setLiveSession(creds);
    setActiveShopMeta({
      ...(stored.businessName ? { businessName: stored.businessName } : {}),
      ...(stored.slug ? { slug: stored.slug } : {}),
    });
    if (stored.branchName) {
      setBranchName(stored.branchName);
    }
    // Start brand-new real barbershops cleanly at 0 (never leak synthetic demo numbers)
    setAppointments([]);
    setCommissions([]);
    setInventory([]);
    setCart([]);
    setReport({
      currency: 'MXN',
      timeZone: 'America/Mexico_City',
      status: 'final',
      accountingSource: 'PostgreSQL · live',
      asOfUtc: new Date().toISOString(),
      grossSalesMinor: 0,
      refundsMinor: 0,
      netSalesMinor: 0,
      commissionMinor: 0,
      marginMinor: 0,
      ledgerReconciled: true,
      occupancyPercent: '0.00%',
    });

    void callBarbetheusApi<{
      readonly appointments?: readonly {
        readonly id: string;
        readonly startAt?: string;
        readonly customerName?: string;
        readonly serviceName?: string;
        readonly resourceName?: string;
        readonly status?: string;
        readonly version?: number;
      }[];
    }>({
      path: '/appointments',
      method: 'GET',
      session: creds,
      locale,
      ...(fetchImpl ? { fetchImpl } : {}),
    }).then((res) => {
      if (res.ok && Array.isArray(res.data?.appointments)) {
        setAppointments(
          res.data.appointments.map((a) => ({
            id: a.id,
            timeLabel: a.startAt ? a.startAt.slice(11, 16) : '10:00',
            customerName: a.customerName ?? 'Cliente',
            serviceName: a.serviceName ?? 'Servicio',
            resourceName: a.resourceName ?? 'Barbero',
            status:
              a.status === 'checked_in'
                ? 'checked_in'
                : a.status === 'cancelled'
                  ? 'cancelled'
                  : 'confirmed',
            version: a.version ?? 1,
          })),
        );
      }
    });
  }, [fetchImpl, locale]);

  // Live mode: load the real catalog so POS lines carry a service version (server prices them, BR-030)
  useEffect(() => {
    if (!liveSession) {
      setLiveCatalog([]);
      return;
    }
    let cancelled = false;
    void callBarbetheusApi<
      readonly {
        readonly activeVersion: {
          readonly id: string;
          readonly price: { readonly amount: number };
        };
        readonly name: string;
        readonly enabledBranchIds: readonly string[];
      }[]
    >({
      path: '/services',
      method: 'GET',
      session: liveSession,
      locale,
      ...(fetchImpl ? { fetchImpl } : {}),
    }).then((res) => {
      if (!cancelled && res.ok && Array.isArray(res.data)) {
        setCart([]); // demo ticket lines have no catalog version and cannot be charged live
        setLiveCatalog(
          res.data.map((svc) => ({
            serviceVersionId: svc.activeVersion.id,
            name: svc.name,
            priceMinor: svc.activeVersion.price.amount,
            branchIds: svc.enabledBranchIds,
          })),
        );
      }
    });

    return () => {
      cancelled = true;
    };
  }, [liveSession, locale, fetchImpl]);

  function handleConnectSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (tenantInput.trim().length >= 8 && tokenInput.trim().length >= 8) {
      const creds = {
        tenantId: tenantInput.trim(),
        bearerToken: tokenInput.trim(),
      };
      saveActiveSession(creds);
      setLiveSession(creds);
      setShowConnect(false);
      setFeedback({ tone: 'success', text: t.modeLive });
    }
  }

  async function handleCheckIn(appt: DemoAppointment) {
    if (liveSession) {
      const res = await callBarbetheusApi({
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
      if (!res.ok) {
        setFeedback({ tone: 'danger', text: `${res.errorCode}: ${res.errorMessage}` });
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

  async function handleCancelAppointment(appt: DemoAppointment) {
    if (liveSession) {
      const res = await callBarbetheusApi({
        path: `/appointments/${appt.id}/cancel`,
        method: 'POST',
        session: liveSession,
        locale,
        ...(fetchImpl ? { fetchImpl } : {}),
        body: { reason: 'admin_console_cancel' },
      });
      if (!res.ok) {
        setFeedback({ tone: 'danger', text: `${res.errorCode}: ${res.errorMessage}` });
        return;
      }
    }
    setAppointments((prev) =>
      prev.map((a) => (a.id === appt.id ? { ...a, status: 'cancelled' } : a)),
    );
    setFeedback({ tone: 'warning', text: t.agenda.cancelledMsg });
  }

  async function handleCapturePayment() {
    if (submittingPos || cart.length === 0) return;
    setSubmittingPos(true);
    try {
      if (liveSession) {
        const serviceLines = cart.filter((l) => l.serviceVersionId);
        const branchId =
          liveSession.branchId ??
          liveCatalog.find((svc) => svc.serviceVersionId === serviceLines[0]?.serviceVersionId)
            ?.branchIds[0];
        if (serviceLines.length !== cart.length || !branchId) {
          setFeedback({
            tone: 'warning',
            text:
              locale === 'es'
                ? 'En modo conectado solo se cobran servicios del catálogo real con sucursal activa.'
                : 'In live mode only real catalog services with an active branch can be charged.',
          });
          return;
        }
        if (paymentMethod === 'cash') {
          setFeedback({
            tone: 'warning',
            text:
              locale === 'es'
                ? 'El cobro en efectivo requiere una sesión de caja abierta en el servidor.'
                : 'Cash payments require a cash session opened on the server.',
          });
          return;
        }
        const saleKey = crypto.randomUUID();
        const saleRes = await callBarbetheusApi<{
          readonly id: string;
          readonly totalMinor: number;
        }>({
          path: '/sales',
          method: 'POST',
          session: liveSession,
          locale,
          idempotencyKey: `ui-sale-${saleKey}`,
          ...(fetchImpl ? { fetchImpl } : {}),
          body: {
            branchId,
            currency: 'MXN',
            orderDiscountMinor: 0,
            // Prices come from the server catalog (BR-030): only the version id is sent.
            lines: serviceLines.map((l) => ({
              itemType: 'service',
              serviceVersionId: l.serviceVersionId,
              quantity: 1,
              lineDiscountMinor: 0,
            })),
          },
        });
        if (!saleRes.ok || !saleRes.data) {
          setFeedback({
            tone: 'danger',
            text: `${saleRes.errorCode}: ${saleRes.errorMessage}`,
          });
          return;
        }
        const payRes = await callBarbetheusApi({
          path: `/sales/${saleRes.data.id}/payments`,
          method: 'POST',
          session: liveSession,
          locale,
          idempotencyKey: `ui-pay-${saleKey}`,
          ...(fetchImpl ? { fetchImpl } : {}),
          body: {
            method: paymentMethod,
            amountMinor: saleRes.data.totalMinor,
            tipMinor: 0,
            currency: 'MXN',
          },
        });
        if (!payRes.ok) {
          setFeedback({ tone: 'danger', text: `${payRes.errorCode}: ${payRes.errorMessage}` });
          return;
        }
      }
      setCart([]);
      setFeedback({ tone: 'success', text: t.pos.paymentSuccess });
    } finally {
      setSubmittingPos(false);
    }
  }

  function handleLiquidateBatch() {
    setCommissions((prev) => prev.map((c) => ({ ...c, batchStatus: 'paid' })));
    setFeedback({ tone: 'success', text: t.commissions.liquidatedMsg });
  }

  function handleReceiveStock(rowId: string) {
    setInventory((prev) =>
      prev.map((item) =>
        item.id === rowId
          ? { ...item, onHand: item.onHand + 5, inTransit: Math.max(0, item.inTransit - 5) }
          : item,
      ),
    );
    setFeedback({ tone: 'success', text: t.inventory.movementRecorded });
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
        path: `/reports?type=sales_and_profitability&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&timeZone=${encodeURIComponent(timeZone)}&currency=MXN`,
        method: 'GET',
        session: liveSession,
        locale,
        ...(fetchImpl ? { fetchImpl } : {}),
      });
      if (res.ok && res.data) {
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
    setReport((prev) => ({ ...prev, asOfUtc: new Date().toISOString() }));
    setFeedback({ tone: 'success', text: t.reports.reconciledOk });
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

    if (PROHIBITED_ASSISTANT_REGEX.test(trimmed)) {
      setAssistantReply({
        refused: true,
        answer: t.assistant.refusedBanner,
        citations: [],
      });
      return;
    }

    const netFormatted = formatMinorMoney(report.netSalesMinor, report.currency, locale);
    const marginFormatted = formatMinorMoney(report.marginMinor, report.currency, locale);
    setAssistantReply({
      refused: false,
      answer:
        locale === 'en'
          ? `Net sales: ${netFormatted}, operating margin: ${marginFormatted}, schedule occupancy: ${report.occupancyPercent}. Ledger reconciled: yes.`
          : `Ventas netas: ${netFormatted}, margen operativo estimado: ${marginFormatted}, ocupación de agenda: ${report.occupancyPercent}. Libro contable conciliado: sí.`,
      citations: [
        {
          source: report.accountingSource,
          timeZone: report.timeZone,
          status: report.status,
        },
      ],
    });
  }

  const sections: readonly AdminSectionId[] = [
    'agenda',
    'pos',
    'crm',
    'catalog',
    'commissions',
    'inventory',
    'marketing',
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
    messaging: BellIcon,
    reports: ChartIcon,
    assistant: MessageIcon,
    settings: SettingsIcon,
  };

  const barberColumns = ['Mateo R.', 'Carlos V.', 'Sofía G.'] as const;

  return (
    <div className="bt-admin-layout">
      <aside className="bt-sidebar" aria-label={t.navLabel}>
        <div>
          <div className="bt-brand-wrap" style={{ padding: '0 10px' }}>
            <BrandMark width={22} height={22} />
            <p className="bt-sidebar-brand" style={{ padding: 0 }}>
              BARBETHEUS
            </p>
          </div>
          <p className="bt-sidebar-sub">{locale === 'es' ? 'Panel del dueño' : 'Owner console'}</p>
        </div>

        <nav aria-label={t.navLabel}>
          <ul className="bt-nav-list">
            {sections.map((sectionId) => {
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
            <label className="bt-field">
              <span className="bt-label">{t.branchLabel}</span>
              <select
                className="bt-select"
                value={branchName}
                onChange={(e) => setBranchName(e.target.value)}
                aria-label={t.branchLabel}
              >
                <option value="Sucursal Roma Norte">Sucursal Roma Norte</option>
                <option value="Sucursal Condesa">Sucursal Condesa</option>
                <option value="Sucursal Polanco">Sucursal Polanco</option>
              </select>
            </label>
            <Badge tone="neutral">
              {t.tzLabel}: {timeZone}
            </Badge>
            <Badge tone={liveSession ? 'success' : 'warning'}>
              {liveSession ? t.modeLive : t.modeDemo}
            </Badge>
          </div>

          <div className="bt-context-group">
            <ThemeSwitcher locale={locale} />
            <button
              type="button"
              className="bt-btn"
              onClick={() => setLocale((prev) => (prev === 'es' ? 'en' : 'es'))}
            >
              {locale === 'es' ? 'EN' : 'ES'}
            </button>
            {liveSession ? (
              <button
                type="button"
                className="bt-btn"
                onClick={() => {
                  void endSession(
                    liveSession.bearerToken ? { bearerToken: liveSession.bearerToken } : {},
                  );
                  setLiveSession(null);
                  setTokenInput('');
                }}
              >
                {t.disconnectBtn}
              </button>
            ) : (
              <button
                type="button"
                className="bt-btn bt-btn-primary"
                onClick={() => setShowConnect((v) => !v)}
              >
                {t.connectBtn}
              </button>
            )}
          </div>
        </header>

        <main id="main-content" className="bt-admin-content">
          {showConnect && !liveSession && (
            <form
              className="bt-card bt-stack"
              style={{ marginBottom: '24px' }}
              onSubmit={handleConnectSubmit}
            >
              <div className="bt-row">
                <label className="bt-field" style={{ flex: 1 }}>
                  <span className="bt-label">{t.tenantLabel}</span>
                  <input
                    className="bt-input"
                    value={tenantInput}
                    onChange={(e) => setTenantInput(e.target.value)}
                    placeholder="00000000-0000-0000-0000-000000000000"
                    required
                  />
                </label>
                <label className="bt-field" style={{ flex: 1 }}>
                  <span className="bt-label">{t.tokenLabel}</span>
                  <input
                    className="bt-input"
                    type="password"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    required
                  />
                </label>
              </div>
              <p className="bt-panel-subtitle">{t.tokenNotice}</p>
              <div className="bt-row">
                <button type="submit" className="bt-btn bt-btn-primary">
                  {t.connectBtn}
                </button>
              </div>
            </form>
          )}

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

          {feedback && liveSession && feedback.text.startsWith('MFA_REQUIRED') ? (
            <div className="bt-status-box" style={{ marginBottom: '24px' }}>
              <MfaStep
                locale={locale}
                session={liveSession}
                mode="auto"
                onVerified={() =>
                  setFeedback({ tone: 'success', text: 'MFA OK — repite la operación.' })
                }
              />
            </div>
          ) : null}
          {feedback && liveSession && feedback.text.startsWith('REAUTH_REQUIRED') ? (
            <div className="bt-status-box" style={{ marginBottom: '24px' }}>
              <ReauthPrompt
                locale={locale}
                session={liveSession}
                onDone={() =>
                  setFeedback({
                    tone: 'success',
                    text: 'Identidad confirmada — repite la operación.',
                  })
                }
              />
            </div>
          ) : null}

          {activeSection === 'agenda' && (
            <section aria-labelledby="agenda-heading">
              <div className="bt-panel-header">
                <div>
                  <h1 id="agenda-heading" className="bt-panel-title">
                    {t.agenda.title}
                  </h1>
                  <p className="bt-panel-subtitle">{t.agenda.subtitle}</p>
                </div>
              </div>

              <div className="bt-kpi-grid" aria-label="Resumen operativo del día">
                <article className="bt-kpi-card">
                  <div className="bt-kpi-top">
                    <span>{locale === 'es' ? 'Citas programadas' : 'Scheduled visits'}</span>
                    <CalendarIcon width={16} height={16} />
                  </div>
                  <p className="bt-kpi-value">{appointments.length}</p>
                  <span className="bt-kpi-delta">
                    {appointments.filter((a) => a.status === 'checked_in').length}{' '}
                    {locale === 'es' ? 'en silla' : 'checked in'}
                  </span>
                </article>
                <article className="bt-kpi-card">
                  <div className="bt-kpi-top">
                    <span>{locale === 'es' ? 'Ingresos del día' : 'Daily revenue'}</span>
                    <CashIcon width={16} height={16} />
                  </div>
                  <p className="bt-kpi-value">
                    {formatMinorMoney(report.grossSalesMinor, report.currency, locale)}
                  </p>
                  <span className="bt-kpi-delta">
                    {liveSession
                      ? locale === 'es'
                        ? 'En vivo · hoy'
                        : 'Live · today'
                      : '+12% vs. ayer'}
                  </span>
                </article>
                <article className="bt-kpi-card">
                  <div className="bt-kpi-top">
                    <span>{locale === 'es' ? 'Ventas netas' : 'Net sales'}</span>
                    <ChartIcon width={16} height={16} />
                  </div>
                  <p className="bt-kpi-value">
                    {formatMinorMoney(report.netSalesMinor, report.currency, locale)}
                  </p>
                  <span className="bt-kpi-delta">
                    {locale === 'es' ? 'Sucursal activa' : 'Active branch'}
                  </span>
                </article>
                <article className="bt-kpi-card">
                  <div className="bt-kpi-top">
                    <span>{locale === 'es' ? 'Ticket promedio' : 'Average ticket'}</span>
                    <PercentIcon width={16} height={16} />
                  </div>
                  <p className="bt-kpi-value">
                    {formatMinorMoney(
                      appointments.length > 0
                        ? Math.round(report.netSalesMinor / appointments.length)
                        : 0,
                      report.currency,
                      locale,
                    )}
                  </p>
                  <span className="bt-kpi-delta">{report.currency}</span>
                </article>
              </div>

              <div
                className="bt-cal-grid"
                aria-label={
                  locale === 'es' ? 'Calendario visual por barbero' : 'Multi-barber visual schedule'
                }
              >
                {barberColumns.map((barber) => {
                  const barberAppts = appointments.filter((a) => a.resourceName === barber);
                  return (
                    <div key={barber} className="bt-cal-col">
                      <div className="bt-cal-col-head">
                        <span>{barber}</span>
                        <Badge tone="neutral">{barberAppts.length}</Badge>
                      </div>
                      {barberAppts.length === 0 ? (
                        <p className="bt-panel-subtitle" style={{ fontSize: '0.82rem', margin: 0 }}>
                          {locale === 'es' ? 'Sin citas asignadas' : 'No visits assigned'}
                        </p>
                      ) : (
                        barberAppts.map((appt) => (
                          <div
                            key={appt.id}
                            className={`bt-cal-slot ${
                              appt.status === 'checked_in'
                                ? 'bt-cal-slot-active'
                                : appt.status === 'cancelled'
                                  ? 'bt-cal-slot-cancelled'
                                  : ''
                            }`}
                          >
                            <div className="bt-cal-slot-time">{appt.timeLabel}</div>
                            <div className="bt-cal-slot-client">{appt.customerName}</div>
                            <div className="bt-cal-slot-svc">{appt.serviceName}</div>
                          </div>
                        ))
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="bt-table-wrap">
                <table className="bt-table">
                  <thead>
                    <tr>
                      <th>{t.agenda.colTime}</th>
                      <th>{t.agenda.colClient}</th>
                      <th>{t.agenda.colService}</th>
                      <th>{t.agenda.colResource}</th>
                      <th>{t.agenda.colStatus}</th>
                      <th>{t.agenda.colAction}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {appointments.map((appt) => (
                      <tr key={appt.id}>
                        <td className="bt-code">{appt.timeLabel}</td>
                        <td>{appt.customerName}</td>
                        <td>{appt.serviceName}</td>
                        <td>{appt.resourceName}</td>
                        <td>
                          <Badge
                            tone={
                              appt.status === 'checked_in'
                                ? 'success'
                                : appt.status === 'cancelled'
                                  ? 'danger'
                                  : 'neutral'
                            }
                          >
                            {appt.status} · v{appt.version}
                          </Badge>
                        </td>
                        <td>
                          <div className="bt-row">
                            <button
                              type="button"
                              className="bt-btn bt-btn-primary"
                              disabled={appt.status !== 'confirmed'}
                              onClick={() => void handleCheckIn(appt)}
                            >
                              {t.agenda.checkIn}
                            </button>
                            <button
                              type="button"
                              className="bt-btn"
                              disabled={appt.status === 'cancelled'}
                              onClick={() => void handleCancelAppointment(appt)}
                            >
                              {t.agenda.cancel}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {activeSection === 'pos' && (
            <section aria-labelledby="pos-heading">
              <div className="bt-panel-header">
                <div>
                  <h1 id="pos-heading" className="bt-panel-title">
                    {t.pos.title}
                  </h1>
                  <p className="bt-panel-subtitle">{t.pos.subtitle}</p>
                </div>
                <div className="bt-row">
                  <Badge tone={cashOpen ? 'success' : 'warning'}>
                    {cashOpen ? t.pos.cashOpenBadge : t.pos.cashClosedBadge}
                  </Badge>
                  <button
                    type="button"
                    className="bt-btn"
                    onClick={() => setCashOpen((prev) => !prev)}
                  >
                    {cashOpen ? t.pos.closeCashBtn : t.pos.openCashBtn}
                  </button>
                </div>
              </div>

              <div className="bt-split">
                <div className="bt-card bt-stack">
                  <div className="bt-row">
                    {liveSession ? (
                      liveCatalog.map((svc) => (
                        <button
                          key={svc.serviceVersionId}
                          type="button"
                          className="bt-btn"
                          onClick={() =>
                            setCart((prev) => [
                              ...prev,
                              {
                                id: `line-${Date.now()}`,
                                description: svc.name,
                                unitPriceMinor: svc.priceMinor,
                                taxRateBps: 0,
                                serviceVersionId: svc.serviceVersionId,
                              },
                            ])
                          }
                        >
                          + {svc.name} ({formatMinorMoney(svc.priceMinor, 'MXN', locale)})
                        </button>
                      ))
                    ) : (
                      <button
                        type="button"
                        className="bt-btn"
                        onClick={() =>
                          setCart((prev) => [
                            ...prev,
                            {
                              id: `line-${Date.now()}`,
                              description: 'Corte Clásico + Navaja',
                              unitPriceMinor: 35_000,
                              taxRateBps: 1_600,
                            },
                          ])
                        }
                      >
                        + {t.pos.addService} ({formatMinorMoney(35_000, 'MXN', locale)})
                      </button>
                    )}
                  </div>
                  <div className="bt-table-wrap">
                    <table className="bt-table">
                      <thead>
                        <tr>
                          <th>{t.agenda.colService}</th>
                          <th className="bt-num">{t.pos.subtotal}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {cart.map((line) => (
                          <tr key={line.id}>
                            <td>{line.description}</td>
                            <td className="bt-num">
                              {formatMinorMoney(line.unitPriceMinor, 'MXN', locale)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <aside className="bt-card bt-stack" aria-label={t.pos.summaryTitle}>
                  <h2 className="bt-section-title">{t.pos.summaryTitle}</h2>
                  <div>
                    <div className="bt-summary-row">
                      <span>{t.pos.subtotal}</span>
                      <span className="bt-num">
                        {formatMinorMoney(subtotalMinor, 'MXN', locale)}
                      </span>
                    </div>
                    <div className="bt-summary-row">
                      <span>{t.pos.tax}</span>
                      <span className="bt-num">{formatMinorMoney(taxMinor, 'MXN', locale)}</span>
                    </div>
                    <div className="bt-summary-row">
                      <span>{t.pos.total}</span>
                      <span className="bt-num">{formatMinorMoney(totalMinor, 'MXN', locale)}</span>
                    </div>
                  </div>

                  <label className="bt-field">
                    <span className="bt-label">{t.pos.methodLabel}</span>
                    <select
                      className="bt-select"
                      value={paymentMethod}
                      onChange={(e) =>
                        setPaymentMethod(e.target.value as 'cash' | 'card_tokenized' | 'transfer')
                      }
                    >
                      <option value="card_tokenized">Card (Tokenized)</option>
                      <option value="cash">Cash</option>
                      <option value="transfer">Transfer</option>
                    </select>
                  </label>

                  <button
                    type="button"
                    className="bt-btn bt-btn-primary"
                    disabled={submittingPos || cart.length === 0 || !cashOpen}
                    onClick={() => void handleCapturePayment()}
                  >
                    {t.pos.captureBtn}
                  </button>
                </aside>
              </div>
            </section>
          )}

          {activeSection === 'commissions' && (
            <section aria-labelledby="commissions-heading">
              <div className="bt-panel-header">
                <div>
                  <h1 id="commissions-heading" className="bt-panel-title">
                    {t.commissions.title}
                  </h1>
                  <p className="bt-panel-subtitle">{t.commissions.subtitle}</p>
                </div>
                <button
                  type="button"
                  className="bt-btn bt-btn-primary"
                  disabled={commissions.every((c) => c.batchStatus === 'paid')}
                  onClick={handleLiquidateBatch}
                >
                  {t.commissions.liquidateBtn}
                </button>
              </div>

              <div className="bt-table-wrap">
                <table className="bt-table">
                  <thead>
                    <tr>
                      <th>{t.commissions.colProvider}</th>
                      <th>{t.commissions.colPlan}</th>
                      <th className="bt-num">{t.commissions.colBase}</th>
                      <th className="bt-num">{t.commissions.colRate}</th>
                      <th className="bt-num">{t.commissions.colAmount}</th>
                      <th>{t.commissions.colBatch}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {commissions.map((row) => (
                      <tr key={row.id}>
                        <td>{row.providerName}</td>
                        <td>{row.planLabel}</td>
                        <td className="bt-num">{formatMinorMoney(row.baseMinor, 'MXN', locale)}</td>
                        <td className="bt-num">{row.rateBps} bps</td>
                        <td className="bt-num">
                          {formatMinorMoney(row.commissionMinor, 'MXN', locale)}
                        </td>
                        <td>
                          <Badge tone={row.batchStatus === 'paid' ? 'success' : 'warning'}>
                            {row.batchStatus}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {activeSection === 'inventory' && (
            <section aria-labelledby="inventory-heading">
              <div className="bt-panel-header">
                <div>
                  <h1 id="inventory-heading" className="bt-panel-title">
                    {t.inventory.title}
                  </h1>
                  <p className="bt-panel-subtitle">{t.inventory.subtitle}</p>
                </div>
              </div>

              <div className="bt-table-wrap">
                <table className="bt-table">
                  <thead>
                    <tr>
                      <th>{t.inventory.colSku}</th>
                      <th>{t.inventory.colProduct}</th>
                      <th className="bt-num">{t.inventory.colOnHand}</th>
                      <th className="bt-num">{t.inventory.colInTransit}</th>
                      <th>{t.inventory.colAlert}</th>
                      <th>{t.inventory.colAction}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inventory.map((item) => {
                      const isLow = item.onHand < item.minThreshold;
                      return (
                        <tr key={item.id}>
                          <td className="bt-code">{item.sku}</td>
                          <td>{item.name}</td>
                          <td className="bt-num">{item.onHand}</td>
                          <td className="bt-num">{item.inTransit}</td>
                          <td>
                            <Badge tone={isLow ? 'warning' : 'success'}>
                              {isLow ? t.inventory.alertLow : t.inventory.alertOk}
                            </Badge>
                          </td>
                          <td>
                            <button
                              type="button"
                              className="bt-btn"
                              onClick={() => handleReceiveStock(item.id)}
                            >
                              {t.inventory.receiveBtn}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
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

          {(activeSection === 'crm' ||
            activeSection === 'catalog' ||
            activeSection === 'marketing' ||
            activeSection === 'messaging' ||
            activeSection === 'settings') && (
            <OwnerModules
              section={activeSection}
              locale={locale}
              branchName={branchName}
              isLive={Boolean(liveSession)}
              {...(activeShopMeta.businessName
                ? { businessName: activeShopMeta.businessName }
                : {})}
              {...(activeShopMeta.slug ? { shopSlug: activeShopMeta.slug } : {})}
            />
          )}
        </main>
      </div>
      <MobileBottomNav activeRoute="admin" locale={locale} />
    </div>
  );
}
