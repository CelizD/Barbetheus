'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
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
import {
  buildCalendarMonthDays,
  buildCalendarWeekDays,
} from '@/modules/booking/domain/multi-service-and-recurrence';
import {
  summarizeOperatingPnL,
  type OperatingExpenseItem,
} from '@/modules/finance/domain/expenses-and-pnl';
import { getAdminCopy, type AdminSectionId } from './copy';
import { OwnerModules } from './OwnerModules';
import { AnalyticsCharts } from '@/ui/reports/AnalyticsCharts';
import { MobileBottomNav } from '@/ui/components/MobileBottomNav';

interface DemoAppointment {
  readonly id: string;
  readonly timeLabel: string;
  readonly customerName: string;
  readonly serviceName: string;
  readonly resourceName: string;
  readonly status: string;
  readonly version: number;
}

interface PosCartLine {
  readonly id: string;
  readonly description: string;
  readonly unitPriceMinor: number;
  readonly taxRateBps: number;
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
  readonly mvpMode?: boolean;
  /** Synthetic workspace used only by explicit demos and component tests. */
  readonly demoMode?: boolean;
  readonly initialLocale?: 'es' | 'en';
  readonly fetchImpl?: typeof fetch;
}

export function AdminConsole({
  initialLocale = 'es',
  fetchImpl,
  mvpMode = false,
  demoMode = false,
}: AdminConsoleProps) {
  const [locale, setLocale] = useState<'es' | 'en'>(initialLocale);
  const [activeSection, setActiveSection] = useState<AdminSectionId>('agenda');
  const [branchName, setBranchName] = useState(demoMode ? 'Sucursal Roma Norte' : '');
  const [timeZone, setTimeZone] = useState('America/Mexico_City');
  const [branches, setBranches] = useState<readonly BranchRecord[]>([]);
  const [branchId, setBranchId] = useState('');
  const [access, setAccess] = useState<'loading' | 'signed-out' | 'security' | 'error' | 'ready'>(
    demoMode ? 'ready' : 'loading',
  );
  const [retry, setRetry] = useState(0);
  const [agendaLoading, setAgendaLoading] = useState(!demoMode);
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

  // Domain states
  const [appointments, setAppointments] = useState<readonly DemoAppointment[]>(
    demoMode ? INITIAL_APPOINTMENTS : [],
  );
  const [cart, setCart] = useState<readonly PosCartLine[]>(
    demoMode
      ? [
          {
            id: 'line-1',
            description: 'Corte Clásico + Navaja',
            unitPriceMinor: 35_000,
            taxRateBps: 1_600,
          },
        ]
      : [],
  );
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'card_tokenized' | 'transfer'>(
    'card_tokenized',
  );
  const [cashOpen, setCashOpen] = useState(demoMode);
  const [submittingPos, setSubmittingPos] = useState(false);

  const [commissions, setCommissions] = useState<readonly CommissionRow[]>(
    demoMode ? INITIAL_COMMISSIONS : [],
  );
  const [inventory, setInventory] = useState<readonly InventoryRow[]>(
    demoMode ? INITIAL_INVENTORY : [],
  );
  const [report, setReport] = useState<ReportSnapshot>(
    demoMode
      ? INITIAL_REPORT
      : {
          ...INITIAL_REPORT,
          accountingSource: '',
          grossSalesMinor: 0,
          refundsMinor: 0,
          netSalesMinor: 0,
          commissionMinor: 0,
          marginMinor: 0,
          ledgerReconciled: false,
          occupancyPercent: '—',
        },
  );

  const [reportLoaded, setReportLoaded] = useState(demoMode);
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

  const [calendarView, setCalendarView] = useState<'day' | 'week' | 'month'>('day');
  const [timeBlocks, setTimeBlocks] = useState<
    readonly { readonly id: string; readonly barber: string; readonly label: string }[]
  >([]);
  const [blockBarber, setBlockBarber] = useState(demoMode ? 'Mateo R.' : '');
  const [blockReason, setBlockReason] = useState('');

  const [purchaseOrders, setPurchaseOrders] = useState<
    readonly {
      readonly id: string;
      readonly supplier: string;
      readonly items: string;
      readonly totalMinor: number;
      readonly status: 'ordered' | 'received';
    }[]
  >(
    demoMode
      ? [
          {
            id: 'po-1',
            supplier: 'Distribuidora Barber Pro MX',
            items: '20x Pomada Mate + 50x Navajas Doble Filo',
            totalMinor: 420_000,
            status: 'ordered',
          },
        ]
      : [],
  );
  const [poSupplier, setPoSupplier] = useState('');
  const [poItems, setPoItems] = useState('');

  const [operatingExpenses, setOperatingExpenses] = useState<readonly OperatingExpenseItem[]>(
    demoMode
      ? [
          {
            id: 'exp-1',
            category: 'rent',
            description: 'Renta mensual sucursal',
            amountMinor: 85_000,
          },
          {
            id: 'exp-2',
            category: 'supplies',
            description: 'Insumos y toallas',
            amountMinor: 25_000,
          },
        ]
      : [],
  );
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');

  const [activeShopMeta, setActiveShopMeta] = useState<{
    readonly businessName?: string;
    readonly slug?: string;
  }>({});

  useEffect(() => {
    if (demoMode) return;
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
  }, [demoMode, fetchImpl, locale, retry]);

  useEffect(() => {
    if (demoMode || !liveSession) return;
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
  }, [demoMode, liveSession, branchId, fetchImpl, locale, timeZone]);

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

  async function handleCheckIn(appt: DemoAppointment) {
    if (liveSession) {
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

  async function handleCancelAppointment(appt: DemoAppointment) {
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

  async function handleCapturePayment() {
    if (submittingPos || cart.length === 0) return;
    setSubmittingPos(true);
    try {
      if (liveSession) {
        const res = await callBarbetheusApi({
          path: '/sales',
          method: 'POST',
          session: liveSession,
          locale,
          idempotencyKey: `ui-pos-${Date.now()}`,
          ...(fetchImpl ? { fetchImpl } : {}),
          body: {
            currency: 'MXN',
            orderDiscountMinor: 0,
            lines: cart.map((l) => ({
              itemType: 'service',
              description: l.description,
              quantity: 1,
              unitPriceMinor: l.unitPriceMinor,
              lineDiscountMinor: 0,
              taxRateBps: l.taxRateBps,
              taxMode: 'exclusive',
            })),
          },
        });
        if (!res.ok) {
          setFeedback({ tone: 'danger', text: `${res.errorCode}: ${res.errorMessage}` });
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

  if (!demoMode && access !== 'ready') {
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
          {!demoMode && (
            <div className="bt-owner-sidebar-shop">
              <span className="bt-owner-avatar">
                {(activeShopMeta.businessName || branchName || 'B').slice(0, 1).toUpperCase()}
              </span>
              <div>
                <strong>{activeShopMeta.businessName || branchName || 'Barbetheus'}</strong>
                <small>{locale === 'es' ? 'Mi barbería' : 'My barbershop'}</small>
              </div>
            </div>
          )}
        </div>

        <nav aria-label={t.navLabel}>
          <ul className="bt-nav-list">
            {sections
              .filter((id) => demoMode || accountRole === 'owner' || id !== 'settings')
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
            {demoMode ? (
              <>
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
                <Badge tone="warning">{locale === 'es' ? 'Demostración' : 'Demo'}</Badge>
              </>
            ) : branches.length > 1 ? (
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
            <button
              type="button"
              className="bt-btn"
              onClick={() => setLocale((prev) => (prev === 'es' ? 'en' : 'es'))}
            >
              {locale === 'es' ? 'EN' : 'ES'}
            </button>
            {!demoMode && accountName && <span className="bt-owner-account">{accountName}</span>}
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

          {activeSection === 'agenda' && !demoMode && (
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
          {activeSection === 'agenda' && demoMode && (
            <section aria-labelledby="agenda-heading">
              <div className="bt-panel-header">
                <div>
                  <h1 id="agenda-heading" className="bt-panel-title">
                    {t.agenda.title}
                  </h1>
                  <p className="bt-panel-subtitle">{t.agenda.subtitle}</p>
                </div>
                <div
                  className="bt-row"
                  role="group"
                  aria-label={locale === 'es' ? 'Vista de calendario' : 'Calendar view'}
                >
                  <button
                    type="button"
                    className={calendarView === 'day' ? 'bt-btn bt-btn-primary' : 'bt-btn'}
                    onClick={() => setCalendarView('day')}
                  >
                    {locale === 'es' ? 'Día' : 'Day'}
                  </button>
                  <button
                    type="button"
                    className={calendarView === 'week' ? 'bt-btn bt-btn-primary' : 'bt-btn'}
                    onClick={() => setCalendarView('week')}
                  >
                    {locale === 'es' ? 'Semana' : 'Week'}
                  </button>
                  <button
                    type="button"
                    className={calendarView === 'month' ? 'bt-btn bt-btn-primary' : 'bt-btn'}
                    onClick={() => setCalendarView('month')}
                  >
                    {locale === 'es' ? 'Mes' : 'Month'}
                  </button>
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

              {calendarView === 'week' ? (
                <div
                  className="bt-card bt-stack"
                  aria-label={locale === 'es' ? 'Vista semanal' : 'Weekly calendar view'}
                >
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
                      gap: '10px',
                    }}
                  >
                    {buildCalendarWeekDays(new Date().toISOString(), locale).map((day) => (
                      <div
                        key={day.isoDate}
                        style={{
                          padding: '12px',
                          borderRadius: '12px',
                          border: day.isToday
                            ? '2px solid var(--bt-brand-brass)'
                            : '1px solid var(--bt-border)',
                          background: day.isToday
                            ? 'var(--bt-brand-brass-soft)'
                            : 'var(--bt-slate-50)',
                        }}
                      >
                        <div style={{ fontSize: '0.78rem', color: 'var(--bt-muted)' }}>
                          {day.dayLabel}
                        </div>
                        <div style={{ fontSize: '1.2rem', fontWeight: 700 }}>{day.dayNumber}</div>
                        <div style={{ fontSize: '0.75rem', marginTop: '6px' }}>
                          {day.isToday
                            ? `${appointments.length} ${locale === 'es' ? 'citas' : 'visits'}`
                            : locale === 'es'
                              ? 'Disponible'
                              : 'Open'}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {calendarView === 'month' ? (
                <div
                  className="bt-card bt-stack"
                  aria-label={locale === 'es' ? 'Vista mensual' : 'Monthly calendar view'}
                >
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
                      gap: '8px',
                    }}
                  >
                    {buildCalendarMonthDays(
                      new Date().getUTCFullYear(),
                      new Date().getUTCMonth(),
                      new Date().toISOString(),
                      locale,
                    ).map((day) => (
                      <div
                        key={day.isoDate}
                        style={{
                          padding: '8px 10px',
                          borderRadius: '10px',
                          border: day.isToday
                            ? '2px solid var(--bt-brand-brass)'
                            : '1px solid var(--bt-border)',
                          background: day.isToday
                            ? 'var(--bt-brand-brass-soft)'
                            : 'var(--bt-white)',
                          fontSize: '0.8rem',
                        }}
                      >
                        <strong>{day.dayNumber}</strong>{' '}
                        <span style={{ color: 'var(--bt-muted)' }}>{day.dayLabel}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <form
                className="bt-card bt-row"
                style={{ padding: '14px 18px' }}
                onSubmit={(e) => {
                  e.preventDefault();
                  const label =
                    blockReason.trim() ||
                    (locale === 'es' ? 'Comida (14:00–15:00)' : 'Lunch (14:00–15:00)');
                  setTimeBlocks((prev) => [
                    { id: `blk-${Date.now()}`, barber: blockBarber, label },
                    ...prev,
                  ]);
                  setBlockReason('');
                  setFeedback({
                    tone: 'success',
                    text:
                      locale === 'es'
                        ? `Bloqueo registrado para ${blockBarber}: ${label}`
                        : `Time block added for ${blockBarber}: ${label}`,
                  });
                }}
              >
                <label className="bt-field" style={{ flex: 0.7 }}>
                  <span className="bt-label">
                    {locale === 'es' ? 'Bloquear barbero' : 'Block barber'}
                  </span>
                  <select
                    className="bt-select"
                    value={blockBarber}
                    onChange={(e) => setBlockBarber(e.target.value)}
                  >
                    {barberColumns.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="bt-field" style={{ flex: 1.3 }}>
                  <span className="bt-label">
                    {locale === 'es'
                      ? 'Descanso / comida / tarea interna'
                      : 'Break / lunch / internal block'}
                  </span>
                  <input
                    className="bt-input"
                    value={blockReason}
                    onChange={(e) => setBlockReason(e.target.value)}
                    placeholder={
                      locale === 'es' ? 'Ej. Comida 14:00 – 15:00' : 'e.g. Lunch 14:00 – 15:00'
                    }
                  />
                </label>
                <button type="submit" className="bt-btn" style={{ alignSelf: 'flex-end' }}>
                  {locale === 'es' ? 'Bloquear horario' : 'Block slot'}
                </button>
              </form>

              {timeBlocks.length > 0 ? (
                <div className="bt-row" style={{ flexWrap: 'wrap', gap: '8px' }}>
                  {timeBlocks.map((blk) => (
                    <Badge key={blk.id} tone="warning">
                      {blk.barber} · {blk.label}
                    </Badge>
                  ))}
                </div>
              ) : null}

              <div
                className="bt-cal-grid"
                aria-label={
                  locale === 'es' ? 'Calendario visual por barbero' : 'Multi-barber visual schedule'
                }
              >
                {barberColumns.map((barber) => {
                  const barberAppts = appointments.filter((a) => a.resourceName === barber);
                  return (
                    <div
                      key={barber}
                      className="bt-cal-col"
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        const draggedId = e.dataTransfer?.getData('text/plain');
                        if (!draggedId) return;
                        setAppointments((prev) =>
                          prev.map((a) =>
                            a.id === draggedId
                              ? { ...a, resourceName: barber, version: a.version + 1 }
                              : a,
                          ),
                        );
                        setFeedback({
                          tone: 'success',
                          text:
                            locale === 'es'
                              ? `Cita reasignada a ${barber} (drag & drop).`
                              : `Appointment reassigned to ${barber} (drag & drop).`,
                        });
                      }}
                    >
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
                            draggable
                            onDragStart={(e) => {
                              e.dataTransfer?.setData('text/plain', appt.id);
                            }}
                            style={{ cursor: 'grab' }}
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

              <div className="bt-card bt-stack" style={{ marginTop: '20px' }}>
                <h2 className="bt-section-title">
                  {locale === 'es' ? 'Órdenes de compra a proveedores' : 'Supplier purchase orders'}
                </h2>
                <form
                  className="bt-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!poSupplier.trim() || !poItems.trim()) return;
                    setPurchaseOrders((prev) => [
                      {
                        id: `po-${Date.now()}`,
                        supplier: poSupplier.trim(),
                        items: poItems.trim(),
                        totalMinor: 150_000,
                        status: 'ordered',
                      },
                      ...prev,
                    ]);
                    setPoSupplier('');
                    setPoItems('');
                    setFeedback({
                      tone: 'success',
                      text: locale === 'es' ? 'Orden de compra creada.' : 'Purchase order created.',
                    });
                  }}
                >
                  <label className="bt-field" style={{ flex: 1 }}>
                    <span className="bt-label">{locale === 'es' ? 'Proveedor' : 'Supplier'}</span>
                    <input
                      className="bt-input"
                      value={poSupplier}
                      onChange={(e) => setPoSupplier(e.target.value)}
                      placeholder={
                        locale === 'es' ? 'Ej. Distribuidora Norte' : 'e.g. North Supply'
                      }
                    />
                  </label>
                  <label className="bt-field" style={{ flex: 1.4 }}>
                    <span className="bt-label">
                      {locale === 'es' ? 'Insumos / productos' : 'Items'}
                    </span>
                    <input
                      className="bt-input"
                      value={poItems}
                      onChange={(e) => setPoItems(e.target.value)}
                      placeholder={locale === 'es' ? 'Ej. 10x Cera mate' : 'e.g. 10x Matte wax'}
                    />
                  </label>
                  <button
                    type="submit"
                    className="bt-btn bt-btn-primary"
                    style={{ alignSelf: 'flex-end' }}
                  >
                    {locale === 'es' ? 'Crear orden' : 'Create order'}
                  </button>
                </form>

                <div className="bt-table-wrap">
                  <table className="bt-table">
                    <thead>
                      <tr>
                        <th>{locale === 'es' ? 'Proveedor' : 'Supplier'}</th>
                        <th>{locale === 'es' ? 'Detalle' : 'Items'}</th>
                        <th className="bt-num">{locale === 'es' ? 'Costo' : 'Cost'}</th>
                        <th>{locale === 'es' ? 'Estado' : 'Status'}</th>
                        <th>{locale === 'es' ? 'Acción' : 'Action'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {purchaseOrders.map((po) => (
                        <tr key={po.id}>
                          <td>
                            <strong>{po.supplier}</strong>
                          </td>
                          <td>{po.items}</td>
                          <td className="bt-num">
                            {formatMinorMoney(po.totalMinor, 'MXN', locale)}
                          </td>
                          <td>
                            <Badge tone={po.status === 'received' ? 'success' : 'warning'}>
                              {po.status === 'received'
                                ? locale === 'es'
                                  ? 'Recibida'
                                  : 'Received'
                                : locale === 'es'
                                  ? 'En camino'
                                  : 'Ordered'}
                            </Badge>
                          </td>
                          <td>
                            <button
                              type="button"
                              className="bt-btn"
                              disabled={po.status === 'received'}
                              onClick={() => {
                                setPurchaseOrders((prev) =>
                                  prev.map((row) =>
                                    row.id === po.id ? { ...row, status: 'received' } : row,
                                  ),
                                );
                                setFeedback({
                                  tone: 'success',
                                  text:
                                    locale === 'es'
                                      ? `Orden de ${po.supplier} recibida en inventario.`
                                      : `Order from ${po.supplier} received.`,
                                });
                              }}
                            >
                              {locale === 'es' ? 'Marcar recibida' : 'Mark received'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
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
              {demoMode &&
                (() => {
                  const pnl = summarizeOperatingPnL({
                    grossRevenueMinor: report.netSalesMinor,
                    expenses: operatingExpenses,
                    averageTicketMinor: 35_000,
                  });
                  return (
                    <div className="bt-card bt-stack" style={{ marginTop: '20px' }}>
                      <div className="bt-row" style={{ justifyContent: 'space-between' }}>
                        <h2 className="bt-section-title">
                          {locale === 'es'
                            ? 'Gastos operativos e Ingresos vs. Gastos'
                            : 'Operating expenses & Revenue vs. Expenses'}
                        </h2>
                        <Badge tone={pnl.isProfitable ? 'success' : 'warning'}>
                          {locale === 'es'
                            ? `Punto de equilibrio: ${pnl.breakEvenCutsNeeded} cortes`
                            : `Break-even: ${pnl.breakEvenCutsNeeded} cuts`}
                        </Badge>
                      </div>

                      <div className="bt-kpi-grid">
                        <article className="bt-kpi-card">
                          <span className="bt-tagline">
                            {locale === 'es' ? 'Gastos registrados' : 'Recorded expenses'}
                          </span>
                          <p className="bt-kpi-value">
                            {formatMinorMoney(pnl.totalExpensesMinor, report.currency, locale)}
                          </p>
                        </article>
                        <article className="bt-kpi-card">
                          <span className="bt-tagline">
                            {locale === 'es' ? 'Utilidad operativa' : 'Operating profit'}
                          </span>
                          <p className="bt-kpi-value">
                            {formatMinorMoney(pnl.netProfitMinor, report.currency, locale)}
                          </p>
                        </article>
                      </div>

                      <form
                        className="bt-row"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const parsedPesos = Number.parseInt(expAmount, 10);
                          if (
                            !expDesc.trim() ||
                            !Number.isFinite(parsedPesos) ||
                            parsedPesos <= 0
                          ) {
                            return;
                          }
                          setOperatingExpenses((prev) => [
                            {
                              id: `exp-${Date.now()}`,
                              category: 'supplies',
                              description: expDesc.trim(),
                              amountMinor: parsedPesos * 100,
                            },
                            ...prev,
                          ]);
                          setExpDesc('');
                          setExpAmount('');
                          setFeedback({
                            tone: 'success',
                            text:
                              locale === 'es'
                                ? 'Gasto operativo registrado.'
                                : 'Operating expense recorded.',
                          });
                        }}
                      >
                        <label className="bt-field" style={{ flex: 1.4 }}>
                          <span className="bt-label">
                            {locale === 'es' ? 'Concepto del gasto' : 'Expense description'}
                          </span>
                          <input
                            className="bt-input"
                            value={expDesc}
                            onChange={(e) => setExpDesc(e.target.value)}
                            placeholder={
                              locale === 'es' ? 'Ej. Recibo de luz' : 'e.g. Electric bill'
                            }
                          />
                        </label>
                        <label className="bt-field" style={{ flex: 0.8 }}>
                          <span className="bt-label">
                            {locale === 'es' ? 'Monto (MXN)' : 'Amount (MXN)'}
                          </span>
                          <input
                            className="bt-input"
                            type="number"
                            min="1"
                            value={expAmount}
                            onChange={(e) => setExpAmount(e.target.value)}
                            placeholder="500"
                          />
                        </label>
                        <button
                          type="submit"
                          className="bt-btn bt-btn-primary"
                          style={{ alignSelf: 'flex-end' }}
                        >
                          {locale === 'es' ? 'Registrar gasto' : 'Add expense'}
                        </button>
                      </form>
                    </div>
                  );
                })()}

              {demoMode && (
                <AnalyticsCharts
                  locale={locale}
                  currency={report.currency}
                  isLive={Boolean(liveSession)}
                  activeBranchName={branchName}
                />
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

          {activeSection === 'settings' && !demoMode && accountRole === 'owner' && liveSession && (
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
          {(activeSection === 'crm' ||
            activeSection === 'catalog' ||
            activeSection === 'marketing' ||
            activeSection === 'messaging' ||
            (activeSection === 'settings' && demoMode)) && (
            <OwnerModules
              mvpMode={mvpMode}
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
