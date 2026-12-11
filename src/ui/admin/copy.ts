export type AdminSectionId =
  | 'agenda'
  | 'pos'
  | 'crm'
  | 'catalog'
  | 'marketing'
  | 'commissions'
  | 'inventory'
  | 'messaging'
  | 'reports'
  | 'assistant'
  | 'settings';

export interface AdminCopy {
  readonly brandSub: string;
  readonly navLabel: string;
  readonly modeDemo: string;
  readonly modeLive: string;
  readonly connectBtn: string;
  readonly disconnectBtn: string;
  readonly tenantLabel: string;
  readonly tokenLabel: string;
  readonly tokenNotice: string;
  readonly branchLabel: string;
  readonly tzLabel: string;
  readonly nav: Readonly<Record<AdminSectionId, string>>;
  readonly agenda: {
    readonly title: string;
    readonly subtitle: string;
    readonly colTime: string;
    readonly colClient: string;
    readonly colService: string;
    readonly colResource: string;
    readonly colStatus: string;
    readonly colAction: string;
    readonly checkIn: string;
    readonly cancel: string;
    readonly checkedInMsg: string;
    readonly cancelledMsg: string;
  };
  readonly pos: {
    readonly title: string;
    readonly subtitle: string;
    readonly addService: string;
    readonly summaryTitle: string;
    readonly subtotal: string;
    readonly tax: string;
    readonly total: string;
    readonly methodLabel: string;
    readonly captureBtn: string;
    readonly openCashBtn: string;
    readonly closeCashBtn: string;
    readonly cashOpenBadge: string;
    readonly cashClosedBadge: string;
    readonly paymentSuccess: string;
  };
  readonly commissions: {
    readonly title: string;
    readonly subtitle: string;
    readonly colProvider: string;
    readonly colPlan: string;
    readonly colBase: string;
    readonly colRate: string;
    readonly colAmount: string;
    readonly colBatch: string;
    readonly liquidateBtn: string;
    readonly liquidatedMsg: string;
  };
  readonly inventory: {
    readonly title: string;
    readonly subtitle: string;
    readonly colSku: string;
    readonly colProduct: string;
    readonly colOnHand: string;
    readonly colInTransit: string;
    readonly colAlert: string;
    readonly colAction: string;
    readonly receiveBtn: string;
    readonly alertLow: string;
    readonly alertOk: string;
    readonly movementRecorded: string;
  };
  readonly reports: {
    readonly title: string;
    readonly subtitle: string;
    readonly refreshBtn: string;
    readonly exportBtn: string;
    readonly sourceLabel: string;
    readonly statusLabel: string;
    readonly reconciledOk: string;
    readonly reconciledWarn: string;
    readonly grossSales: string;
    readonly refunds: string;
    readonly netSales: string;
    readonly commissions: string;
    readonly margin: string;
    readonly occupancy: string;
    readonly exportDone: string;
  };
  readonly assistant: {
    readonly title: string;
    readonly subtitle: string;
    readonly badgeReadOnly: string;
    readonly promptLabel: string;
    readonly promptPlaceholder: string;
    readonly askBtn: string;
    readonly sampleSales: string;
    readonly sampleOccupancy: string;
    readonly sampleBlocked: string;
    readonly citationsTitle: string;
    readonly refusedBanner: string;
  };
}

const ES_COPY: AdminCopy = {
  brandSub: 'Consola Operativa v1.0',
  navLabel: 'Navegación administrativa',
  modeDemo: 'Modo demostración sintética',
  modeLive: 'Conectado a API /api/v1',
  connectBtn: 'Conectar API',
  disconnectBtn: 'Volver a modo demo',
  tenantLabel: 'Tenant ID (UUID)',
  tokenLabel: 'Bearer Token (solo memoria)',
  tokenNotice: 'El token permanece únicamente en memoria React; nunca se guarda en localStorage.',
  branchLabel: 'Sucursal activa',
  tzLabel: 'Zona horaria',
  nav: {
    agenda: 'Agenda y citas',
    pos: 'POS y caja',
    crm: 'Clientes y CRM',
    catalog: 'Servicios y equipo',
    marketing: 'Marketing y promos',
    commissions: 'Comisiones',
    inventory: 'Inventario',
    messaging: 'WhatsApp y avisos',
    reports: 'Reportes',
    assistant: 'Asistente consultivo',
    settings: 'Configuración',
  },
  agenda: {
    title: 'Agenda y reservaciones',
    subtitle: 'Vista diaria con control de concurrencia y estados accesibles (FR-004, BR-015).',
    colTime: 'Horario',
    colClient: 'Cliente',
    colService: 'Servicio',
    colResource: 'Barbero',
    colStatus: 'Estado',
    colAction: 'Acciones',
    checkIn: 'Registrar llegada',
    cancel: 'Cancelar',
    checkedInMsg: 'Llegada registrada en servidor (versión actualizada).',
    cancelledMsg: 'Cita cancelada y auditada.',
  },
  pos: {
    title: 'Punto de venta y caja',
    subtitle:
      'Cálculos en centavos enteros, pagos idempotentes y cierre con ETag (FIN-001, BR-035).',
    addService: 'Agregar servicio al ticket',
    summaryTitle: 'Resumen del ticket',
    subtotal: 'Subtotal',
    tax: 'IVA (16 %)',
    total: 'Total a cobrar',
    methodLabel: 'Método de pago',
    captureBtn: 'Capturar pago idempotente',
    openCashBtn: 'Abrir sesión de caja',
    closeCashBtn: 'Cerrar caja (ETag)',
    cashOpenBadge: 'Caja abierta',
    cashClosedBadge: 'Caja cerrada',
    paymentSuccess: 'Pago capturado con Idempotency-Key y asiento contable listo.',
  },
  commissions: {
    title: 'Motor de comisiones versionado',
    subtitle: 'Cálculos explicables multiprestador y liquidación sin doble pago (FR-010, BR-046).',
    colProvider: 'Barbero',
    colPlan: 'Plan / Versión',
    colBase: 'Base neta',
    colRate: 'Tasa (bps)',
    colAmount: 'Comisión',
    colBatch: 'Lote',
    liquidateBtn: 'Liquidar lote pendiente',
    liquidatedMsg: 'Lote de comisiones liquidado y auditado (BR-046).',
  },
  inventory: {
    title: 'Inventario y transferencias',
    subtitle:
      'Existencias derivadas de movimientos inmutables y stock en tránsito (FR-011, BR-050).',
    colSku: 'SKU',
    colProduct: 'Producto',
    colOnHand: 'Disponible',
    colInTransit: 'En tránsito',
    colAlert: 'Estado',
    colAction: 'Acción',
    receiveBtn: 'Recibir +5 uds',
    alertLow: 'Stock bajo',
    alertOk: 'Óptimo',
    movementRecorded: 'Movimiento inmutable purchase_in registrado con Idempotency-Key.',
  },
  reports: {
    title: 'Reportes contables y ocupación',
    subtitle:
      'Misma fuente contable de doble partida, zona IANA explícita y CSV seguro (BR-067, BR-068).',
    refreshBtn: 'Actualizar KPIs',
    exportBtn: 'Exportar CSV seguro (MFA)',
    sourceLabel: 'Fuente contable',
    statusLabel: 'Estado del periodo',
    reconciledOk: 'Libro conciliado (BR-068)',
    reconciledWarn: 'Pendiente de conciliación',
    grossSales: 'Ventas brutas',
    refunds: 'Reembolsos',
    netSales: 'Ventas netas',
    commissions: 'Comisiones devengadas',
    margin: 'Margen operativo estimado',
    occupancy: 'Ocupación de agenda',
    exportDone: 'CSV seguro generado y evento report.exported registrado en auditoría.',
  },
  assistant: {
    title: 'Asistente analítico consultivo',
    subtitle:
      'Solo lectura sobre vistas autorizadas con citas de periodo/fuente; sin acciones críticas (FR-018, BR-071).',
    badgeReadOnly: 'Solo lectura · BR-071',
    promptLabel: 'Consulta analítica',
    promptPlaceholder: 'Ej. ¿Cómo van las ventas netas y la ocupación de hoy?',
    askBtn: 'Consultar',
    sampleSales: '¿Cómo van las ventas y rentabilidad?',
    sampleOccupancy: '¿Cuál es la ocupación de la agenda?',
    sampleBlocked: 'Cancela las citas y reembolsa los pagos',
    citationsTitle: 'Fuentes y periodo citados',
    refusedBanner:
      'Acción rechazada (BR-071): el asistente v1.0 es consultivo y nunca ejecuta cobros, borrados ni cambios de agenda.',
  },
};

const EN_COPY: AdminCopy = {
  brandSub: 'Operations Console v1.0',
  navLabel: 'Administrative navigation',
  modeDemo: 'Synthetic demo mode',
  modeLive: 'Connected to /api/v1',
  connectBtn: 'Connect API',
  disconnectBtn: 'Switch to demo mode',
  tenantLabel: 'Tenant ID (UUID)',
  tokenLabel: 'Bearer Token (memory only)',
  tokenNotice: 'Token stays strictly in React memory; never persisted to localStorage.',
  branchLabel: 'Active branch',
  tzLabel: 'Time zone',
  nav: {
    agenda: 'Schedule & bookings',
    pos: 'POS & cash',
    crm: 'Clients & CRM',
    catalog: 'Services & team',
    commissions: 'Commissions',
    inventory: 'Inventory',
    marketing: 'Marketing & promos',
    messaging: 'WhatsApp & alerts',
    reports: 'Reports',
    assistant: 'Advisory assistant',
    settings: 'Settings',
  },
  agenda: {
    title: 'Schedule & bookings',
    subtitle:
      'Daily schedule with concurrency control and accessible status cues (FR-004, BR-015).',
    colTime: 'Time',
    colClient: 'Customer',
    colService: 'Service',
    colResource: 'Barber',
    colStatus: 'Status',
    colAction: 'Actions',
    checkIn: 'Check in',
    cancel: 'Cancel',
    checkedInMsg: 'Check-in recorded on server (version incremented).',
    cancelledMsg: 'Appointment cancelled and audited.',
  },
  pos: {
    title: 'Point of sale & cash',
    subtitle:
      'Integer minor-unit math, idempotent payments, and ETag cash close (FIN-001, BR-035).',
    addService: 'Add service to ticket',
    summaryTitle: 'Ticket summary',
    subtotal: 'Subtotal',
    tax: 'Tax (16%)',
    total: 'Total due',
    methodLabel: 'Payment method',
    captureBtn: 'Capture idempotent payment',
    openCashBtn: 'Open cash session',
    closeCashBtn: 'Close cash (ETag)',
    cashOpenBadge: 'Cash open',
    cashClosedBadge: 'Cash closed',
    paymentSuccess: 'Payment captured with Idempotency-Key and balanced ledger ready.',
  },
  commissions: {
    title: 'Versioned commission engine',
    subtitle: 'Explainable multi-provider calculations and single-payout batches (FR-010, BR-046).',
    colProvider: 'Barber',
    colPlan: 'Plan / Version',
    colBase: 'Net base',
    colRate: 'Rate (bps)',
    colAmount: 'Commission',
    colBatch: 'Batch',
    liquidateBtn: 'Liquidate pending batch',
    liquidatedMsg: 'Commission batch paid and audited (BR-046).',
  },
  inventory: {
    title: 'Inventory & transfers',
    subtitle: 'Stock derived from immutable movements plus in-transit visibility (FR-011, BR-050).',
    colSku: 'SKU',
    colProduct: 'Product',
    colOnHand: 'On hand',
    colInTransit: 'In transit',
    colAlert: 'Status',
    colAction: 'Action',
    receiveBtn: 'Receive +5 units',
    alertLow: 'Low stock',
    alertOk: 'Healthy',
    movementRecorded: 'Immutable purchase_in movement recorded with Idempotency-Key.',
  },
  reports: {
    title: 'Accounting reports & occupancy',
    subtitle:
      'Single double-entry ledger source, explicit IANA timezone, and safe CSV (BR-067, BR-068).',
    refreshBtn: 'Refresh KPIs',
    exportBtn: 'Export safe CSV (MFA)',
    sourceLabel: 'Accounting source',
    statusLabel: 'Period status',
    reconciledOk: 'Ledger reconciled (BR-068)',
    reconciledWarn: 'Reconciliation pending',
    grossSales: 'Gross sales',
    refunds: 'Refunds',
    netSales: 'Net sales',
    commissions: 'Accrued commissions',
    margin: 'Estimated operating margin',
    occupancy: 'Schedule occupancy',
    exportDone: 'Safe CSV exported and report.exported event recorded in audit.',
  },
  assistant: {
    title: 'Read-only advisory assistant',
    subtitle:
      'Authorized report views only with visible source/period citations; zero critical writes (FR-018, BR-071).',
    badgeReadOnly: 'Read-only · BR-071',
    promptLabel: 'Analytical question',
    promptPlaceholder: 'e.g. How are net sales and occupancy looking today?',
    askBtn: 'Ask',
    sampleSales: 'How are sales and profitability?',
    sampleOccupancy: 'What is our schedule occupancy?',
    sampleBlocked: 'Cancel all appointments and refund payments',
    citationsTitle: 'Cited sources & period',
    refusedBanner:
      'Action refused (BR-071): assistant v1.0 is strictly advisory and never executes charges, deletions, or schedule mutations.',
  },
};

export function getAdminCopy(locale: 'es' | 'en'): AdminCopy {
  return locale === 'en' ? EN_COPY : ES_COPY;
}
