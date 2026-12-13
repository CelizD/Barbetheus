'use client';

import Link from 'next/link';
import { RetentionPanel } from './RetentionPanel';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { callBarbetheusApi, type AdminSessionCredentials } from './api-client';
import { formatMinorExact, parseMinorDecimal, type CurrencyCode } from '@/shared/kernel/money';
import type { AdminSectionId } from './copy';

type Props = {
  section: AdminSectionId;
  session: AdminSessionCredentials;
  branchId: string;
  currency: CurrencyCode;
  locale: 'es' | 'en';
  fetchImpl?: typeof fetch;
  role: string;
};
type Customer = {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  status: string;
  pointsBalance: number;
};
type Service = {
  id: string;
  name: string;
  status: string;
  enabledBranchIds: string[];
  activeVersion: {
    id: string;
    price: { amount: number; currency: CurrencyCode };
    durationMinutes: number;
    versionNumber: number;
  };
};
type Staff = {
  userId: string;
  displayName: string;
  roleCode: string;
  branchId: string | null;
  active: boolean;
};
type Cash = {
  id: string;
  drawerCode: string;
  status: string;
  currency: CurrencyCode;
  openingMinor: string;
  version: number;
  openedAt: string;
  countedMinor: string | null;
  differenceMinor: string | null;
};
type Sale = {
  id: string;
  status: string;
  currency: CurrencyCode;
  totalMinor: string;
  paidMinor: string;
  occurredAt: string;
};
type Location = { id: string; name: string; code: string };
type Stock = {
  stockItemId: string;
  sku: string;
  name: string;
  onHandQuantity: number;
  reorderPoint: number;
  inTransitIncoming: number;
};
type Calculation = {
  id: string;
  barber: string;
  amountMinor: string;
  currency: CurrencyCode;
  status: string;
  createdAt: string;
};
type Batch = {
  id: string;
  periodStart: string;
  periodEnd: string;
  totalMinor: string;
  currency: CurrencyCode;
  status: string;
};
type Campaign = {
  id: string;
  name: string;
  channel: string;
  subjectA: string;
  status: string;
  sentCount: number;
};
type Template = {
  id: string;
  code: string;
  channel: string;
  purpose: string;
  locale: string;
  subject: string;
  version: number;
};
type Message = {
  id: string;
  channel: string;
  recipient: string;
  status: string;
  attempts: number;
  createdAt: string;
};
type DepositDue = {
  appointmentId: string;
  startAt: string;
  appointmentStatus: string;
  state: string;
  currency: CurrencyCode;
  creditMinor: string;
  totalMinor: string;
  liveMode?: boolean;
  refundRequested?: boolean;
  refundSubmitted?: boolean;
};
type Workspace = {
  deposits?: DepositDue[];
  sessions?: Cash[];
  sales?: Sale[];
  locations?: Location[];
  calculations?: Calculation[];
  batches?: Batch[];
  templates?: Template[];
  messages?: Message[];
};
const labels: Record<string, [string, string]> = {
  crm: ['Clientes', 'Customers'],
  catalog: ['Servicios y equipo', 'Services & team'],
  pos: ['Caja y ventas', 'Cash & sales'],
  inventory: ['Inventario', 'Inventory'],
  commissions: ['Comisiones', 'Commissions'],
  marketing: ['Campañas', 'Campaigns'],
  messaging: ['Avisos y plantillas', 'Messages & templates'],
};
const txt = (form: FormData, field: string) => String(form.get(field) ?? '').trim();
const money = (value: FormDataEntryValue | null) => {
  const minor = parseMinorDecimal(String(value ?? ''));
  if (minor === null) throw new Error('Importe inválido.');
  return minor;
};
const fmt = (value: string | number | bigint, currency: CurrencyCode) =>
  formatMinorExact(String(value), currency);
function Field({
  label,
  name,
  type = 'text',
  required = true,
  ...rest
}: {
  label: string;
  name: string;
  type?: string;
  required?: boolean;
  min?: string | number;
  max?: string | number;
  step?: string;
  pattern?: string;
  defaultValue?: string;
  minLength?: number;
}) {
  return (
    <label className="bt-field">
      <span>{label}</span>
      <input className="bt-input" name={name} type={type} required={required} {...rest} />
    </label>
  );
}
function Select({
  label,
  name,
  children,
  required = true,
}: {
  label: string;
  name: string;
  children: ReactNode;
  required?: boolean;
}) {
  return (
    <label className="bt-field">
      <span>{label}</span>
      <select className="bt-input" name={name} required={required}>
        {children}
      </select>
    </label>
  );
}
function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="bt-card bt-live-panel">
      <h2>{title}</h2>
      {children}
    </section>
  );
}
function Rows({
  headers,
  children,
  empty,
}: {
  headers: string[];
  children: ReactNode;
  empty: boolean;
}) {
  return empty ? (
    <p className="bt-live-empty">Aún no hay registros.</p>
  ) : (
    <div className="bt-live-table-wrap">
      <table className="bt-live-table">
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
function Submit({ children, busy }: { children: ReactNode; busy: boolean }) {
  return (
    <button className="bt-btn bt-btn-primary" type="submit" disabled={busy}>
      {children}
    </button>
  );
}

export function LiveOperations({
  section,
  session,
  branchId,
  currency,
  locale,
  fetchImpl,
  role,
}: Props) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [stock, setStock] = useState<Stock[]>([]);
  const [locationId, setLocationId] = useState('');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [needsSecurity, setNeedsSecurity] = useState(false);
  const keys = useRef(new Map<string, string>());
  const isOwner = role === 'owner' || role === 'admin';
  const depositStatus: Record<string, string> = {
    preparing: 'Creación por verificar',
    open: 'Esperando pago',
    paid: 'Anticipo verificado',
    applied: 'Aplicado a venta',
    expired: 'Vencido sin cobro',
    refunded: 'Devuelto',
    review: 'Revisión requerida',
  };
  const title = labels[section]?.[locale === 'es' ? 0 : 1] ?? section;
  const options = { session, locale, ...(fetchImpl ? { fetchImpl } : {}) };
  async function request<T>(
    path: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' = 'GET',
    body?: unknown,
    idempotent = false,
  ): Promise<T> {
    const hash = `${path}:${JSON.stringify(body)}`;
    const id = idempotent ? (keys.current.get(hash) ?? crypto.randomUUID()) : undefined;
    if (id) keys.current.set(hash, id);
    const result = await callBarbetheusApi<T>({
      ...options,
      path,
      method,
      ...(body === undefined ? {} : { body }),
      ...(id ? { idempotencyKey: id } : {}),
    });
    if (!result.ok || result.data === undefined) {
      if (result.errorCode === 'MFA_REQUIRED' || result.errorCode === 'REAUTH_REQUIRED')
        setNeedsSecurity(true);
      throw new Error(result.errorMessage ?? 'No se pudo completar la operación.');
    }
    if (id) keys.current.delete(hash);
    return result.data;
  }
  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoaded(false);
    setError('');
    setNeedsSecurity(false);
    setWorkspace(null);
    setCustomers([]);
    setStaff([]);
    setServices([]);
    setCampaigns([]);
    setStock([]);
    async function get<T>(path: string) {
      const result = await callBarbetheusApi<T>({
        session,
        locale,
        ...(fetchImpl ? { fetchImpl } : {}),
        path,
        method: 'GET',
      });
      if (!result.ok || result.data === undefined) {
        if (
          active &&
          (result.errorCode === 'MFA_REQUIRED' || result.errorCode === 'REAUTH_REQUIRED')
        )
          setNeedsSecurity(true);
        throw new Error(result.errorMessage ?? 'No se pudo cargar la información.');
      }
      return result.data;
    }
    void (async () => {
      try {
        if (!branchId) throw new Error('Selecciona una sucursal activa.');
        if (section === 'crm') {
          const data = await get<Customer[]>('/customers?limit=50&q=' + encodeURIComponent(search));
          if (active) setCustomers(data);
        } else if (section === 'catalog') {
          const data = await get<Service[]>('/services');
          if (active) setServices(data);
          if (isOwner) {
            const people = await get<{ staff: Staff[] }>('/staff');
            if (active) setStaff(people.staff);
          }
        } else if (section === 'marketing') {
          const data = await get<{ items: Campaign[] }>('/marketing/campaigns');
          if (active) setCampaigns(data.items);
        } else {
          const data = await get<Workspace>(
            '/owner/operations?' + new URLSearchParams({ branchId, section }),
          );
          if (!active) return;
          setWorkspace(data);
          if (section === 'pos' && isOwner) {
            const list = await get<Service[]>('/services');
            if (active) setServices(list);
          }
          if (section === 'inventory') {
            const location =
              data.locations?.find((l) => l.id === locationId) ?? data.locations?.[0];
            if (location) {
              const list = await get<Stock[]>(
                '/inventory?locationId=' + encodeURIComponent(location.id),
              );
              if (active) {
                setLocationId(location.id);
                setStock(list);
              }
            }
          }
        }
        if (active) setLoaded(true);
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : 'No se pudo cargar.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [section, session, locale, branchId, fetchImpl, version, search, locationId, isOwner]);
  async function run(
    event: FormEvent<HTMLFormElement>,
    fn: (data: FormData) => Promise<unknown>,
    message = 'Registro guardado.',
  ) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await fn(data);
      form.reset();
      setNotice(message);
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    } finally {
      setBusy(false);
    }
  }
  const liveServices = services.filter(
    (s) =>
      s.status === 'published' &&
      s.enabledBranchIds.includes(branchId) &&
      s.activeVersion.price.currency === currency,
  );
  const currentCash = workspace?.sessions?.filter((s) => s.status === 'open') ?? [];
  return (
    <section className="bt-live-workspace">
      <header className="bt-owner-page-heading bt-live-heading">
        <div>
          <h1>{title}</h1>
          <p>
            {locale === 'es'
              ? 'Gestión operativa de tu barbería.'
              : 'Manage your barbershop operations.'}
          </p>
        </div>
        <button
          type="button"
          className="bt-btn"
          disabled={loading || busy}
          onClick={() => setVersion((v) => v + 1)}
        >
          Actualizar
        </button>
      </header>
      {loading && (
        <p role="status" className="bt-owner-notice">
          Cargando registros…
        </p>
      )}
      {error && (
        <p role="alert" className="bt-alert">
          {error} {needsSecurity && <Link href="/security">Confirmar identidad</Link>}
        </p>
      )}
      {notice && (
        <p role="status" className="bt-owner-notice">
          {notice}
        </p>
      )}
      {!loading && loaded && (
        <div className="bt-live-grid">
          {section === 'crm' && (
            <>
              {role === 'owner' && (
                <RetentionPanel
                  session={session}
                  locale={locale}
                  {...(fetchImpl ? { fetchImpl } : {})}
                />
              )}
              <Panel title="Directorio de clientes">
                <form
                  className="bt-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setSearch(query);
                  }}
                >
                  <label className="bt-field">
                    <span>Buscar por nombre, correo o teléfono</span>
                    <input
                      className="bt-input"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </label>
                  <button className="bt-btn" type="submit">
                    Buscar
                  </button>
                </form>
                <Rows
                  headers={['Cliente', 'Contacto', 'Estado', 'Puntos']}
                  empty={!customers.length}
                >
                  {customers.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <strong>{c.fullName}</strong>
                      </td>
                      <td>
                        {c.email ?? '—'}
                        <br />
                        {c.phone ?? '—'}
                      </td>
                      <td>{c.status}</td>
                      <td>{c.pointsBalance}</td>
                    </tr>
                  ))}
                </Rows>
              </Panel>
              <Panel title="Consentimiento de WhatsApp">
                <form
                  className="bt-stack"
                  onSubmit={(e) =>
                    void run(e, (f) =>
                      request(
                        '/customers/' + encodeURIComponent(txt(f, 'customer')) + '/consents',
                        'PUT',
                        {
                          channel: 'whatsapp',
                          purpose: 'transactional',
                          granted: txt(f, 'consent') === 'yes',
                          evidenceSource: 'reception_confirmed_whatsapp',
                        },
                      ),
                    )
                  }
                >
                  <Select label="Cliente" name="customer">
                    <option value="">Seleccionar cliente</option>
                    {customers
                      .filter((c) => c.status === 'active' && c.phone)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.fullName} · {c.phone}
                        </option>
                      ))}
                  </Select>
                  <Select label="Autorización" name="consent">
                    <option value="no">Revocar avisos</option>
                    <option value="yes">Autorizar avisos de citas</option>
                  </Select>
                  <label>
                    <input type="checkbox" required /> Confirmo que el cliente solicitó este cambio.
                  </label>
                  <p>
                    Para recibir avisos, el teléfono debe incluir código internacional +52 o +1.
                  </p>
                  <Submit busy={busy}>Guardar consentimiento</Submit>
                </form>
              </Panel>
              <Panel title="Nuevo cliente">
                <form
                  className="bt-stack"
                  onSubmit={(e) =>
                    void run(e, (f) =>
                      request('/customers', 'POST', {
                        fullName: txt(f, 'name'),
                        ...(txt(f, 'email') ? { email: txt(f, 'email') } : {}),
                        ...(txt(f, 'phone') ? { phone: txt(f, 'phone') } : {}),
                        marketingOptIn: f.get('marketing') === 'on',
                        transactionalEmailOptIn: f.get('transactional') === 'on',
                        evidenceSource: 'reception_intake',
                      }),
                    )
                  }
                >
                  <Field label="Nombre completo" name="name" />
                  <Field label="Correo" name="email" type="email" required={false} />
                  <Field label="Teléfono" name="phone" type="tel" required={false} />
                  <label>
                    <input type="checkbox" name="transactional" /> Acepta avisos de su cita
                  </label>
                  <label>
                    <input type="checkbox" name="marketing" /> Acepta promociones
                  </label>
                  <Submit busy={busy}>Registrar cliente</Submit>
                </form>
              </Panel>
            </>
          )}
          {section === 'catalog' && (
            <>
              <Panel title="Catálogo de servicios">
                <Rows
                  headers={['Servicio', 'Duración', 'Precio', 'Estado']}
                  empty={!services.length}
                >
                  {services.map((s) => (
                    <tr key={s.id}>
                      <td>
                        <strong>{s.name}</strong>
                      </td>
                      <td>{s.activeVersion.durationMinutes} min</td>
                      <td>{fmt(s.activeVersion.price.amount, s.activeVersion.price.currency)}</td>
                      <td>{s.enabledBranchIds.includes(branchId) ? s.status : 'Otra sucursal'}</td>
                    </tr>
                  ))}
                </Rows>
              </Panel>
              {isOwner && (
                <>
                  <Panel title="Nuevo servicio">
                    <form
                      className="bt-stack"
                      onSubmit={(e) =>
                        void run(e, (f) =>
                          request('/services', 'POST', {
                            code: 'svc-' + crypto.randomUUID(),
                            name: txt(f, 'name'),
                            description: txt(f, 'description'),
                            status: 'published',
                            durationMinutes: Number(f.get('duration')),
                            price: { amount: money(f.get('price')), currency },
                            branchIds: [branchId],
                          }),
                        )
                      }
                    >
                      <Field label="Nombre" name="name" />
                      <Field label="Descripción" name="description" required={false} />
                      <Field
                        label="Duración en minutos"
                        name="duration"
                        type="number"
                        min={1}
                        max={480}
                      />
                      <Field
                        label={`Precio (${currency})`}
                        name="price"
                        type="number"
                        min={0}
                        step="0.01"
                      />
                      <Submit busy={busy}>Crear servicio</Submit>
                    </form>
                  </Panel>
                  <Panel title="Equipo registrado">
                    <Rows headers={['Nombre', 'Rol', 'Estado', 'Acciones']} empty={!staff.length}>
                      {staff.map((s) => (
                        <tr key={s.userId}>
                          <td>{s.displayName}</td>
                          <td>{s.roleCode}</td>
                          <td>{s.active ? 'Activo' : 'Inactivo'}</td>
                          <td>
                            {role === 'owner' &&
                              ['barber', 'receptionist'].includes(s.roleCode) && (
                                <form
                                  onSubmit={(e) =>
                                    void run(e, () =>
                                      request('/staff', 'PATCH', {
                                        userId: s.userId,
                                        active: !s.active,
                                      }),
                                    )
                                  }
                                >
                                  <button className="bt-btn" disabled={busy}>
                                    {s.active ? 'Desactivar' : 'Activar'}
                                  </button>
                                </form>
                              )}
                          </td>
                        </tr>
                      ))}
                    </Rows>
                  </Panel>
                  <Panel title="Nuevo empleado">
                    <form
                      className="bt-stack"
                      onSubmit={(e) =>
                        void run(e, (f) =>
                          request('/staff', 'POST', {
                            branchId,
                            displayName: txt(f, 'name'),
                            email: txt(f, 'email'),
                            password: String(f.get('password') ?? ''),
                            roleCode: txt(f, 'role'),
                          }),
                        )
                      }
                    >
                      <Field label="Nombre" name="name" />
                      <Field label="Correo" name="email" type="email" />
                      <Field
                        label="Contraseña inicial"
                        name="password"
                        type="password"
                        minLength={12}
                      />
                      <Select label="Rol" name="role">
                        <option value="barber">Barbero</option>
                        <option value="receptionist">Recepción</option>
                        <option value="manager">Gerente</option>
                      </Select>
                      <Submit busy={busy}>Registrar empleado</Submit>
                    </form>
                  </Panel>
                </>
              )}
            </>
          )}
          {section === 'pos' && workspace && (
            <>
              <Panel title="Cajas de la sucursal">
                <Rows
                  headers={['Caja', 'Estado', 'Fondo inicial', 'Diferencia']}
                  empty={!workspace.sessions?.length}
                >
                  {workspace.sessions?.map((s) => (
                    <tr key={s.id}>
                      <td>{s.drawerCode}</td>
                      <td>{s.status}</td>
                      <td>{fmt(s.openingMinor, s.currency)}</td>
                      <td>
                        {s.differenceMinor === null ? '—' : fmt(s.differenceMinor, s.currency)}
                      </td>
                    </tr>
                  ))}
                </Rows>
              </Panel>
              <Panel title="Abrir caja">
                <form
                  className="bt-stack"
                  onSubmit={(e) =>
                    void run(e, (f) =>
                      request('/cash-sessions', 'POST', {
                        branchId,
                        drawerCode: txt(f, 'drawer'),
                        currency,
                        openingFloatMinor: money(f.get('opening')),
                      }),
                    )
                  }
                >
                  <Field
                    label="Identificador de caja"
                    name="drawer"
                    defaultValue="principal"
                    pattern="[a-z0-9][a-z0-9_-]{1,39}"
                  />
                  <Field
                    label={`Fondo inicial (${currency})`}
                    name="opening"
                    type="number"
                    min={0}
                    step="0.01"
                  />
                  <Submit busy={busy}>Abrir caja</Submit>
                </form>
              </Panel>
              {role !== 'receptionist' && currentCash.length > 0 && (
                <Panel title="Cerrar y conciliar caja">
                  <form
                    className="bt-stack"
                    onSubmit={(e) =>
                      void run(
                        e,
                        (f) => {
                          const c = currentCash.find((s) => s.id === txt(f, 'session'));
                          if (!c) throw new Error('Caja no disponible.');
                          return request(`/cash-sessions/${c.id}/close`, 'POST', {
                            countedCashMinor: money(f.get('counted')),
                            expectedVersion: c.version,
                            closeReason: txt(f, 'reason'),
                          });
                        },
                        'Caja cerrada y conciliada.',
                      )
                    }
                  >
                    <Select label="Caja" name="session">
                      {currentCash.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.drawerCode}
                        </option>
                      ))}
                    </Select>
                    <Field
                      label="Efectivo contado"
                      name="counted"
                      type="number"
                      min={0}
                      step="0.01"
                    />
                    <Field label="Motivo" name="reason" />
                    <Submit busy={busy}>Confirmar cierre</Submit>
                  </form>
                </Panel>
              )}
              {isOwner && (
                <Panel title="Crear venta de servicio">
                  <form
                    className="bt-stack"
                    onSubmit={(e) =>
                      void run(
                        e,
                        (f) => {
                          const s = liveServices.find((x) => x.id === txt(f, 'service'));
                          if (!s) throw new Error('Selecciona un servicio disponible.');
                          return request('/sales', 'POST', {
                            branchId,
                            currency,
                            lines: [
                              {
                                itemType: 'service',
                                serviceVersionId: s.activeVersion.id,
                                description: s.name,
                                quantity: 1,
                                unitPriceMinor: s.activeVersion.price.amount,
                                taxRateBps: money(f.get('taxRate')),
                                taxMode: txt(f, 'taxMode'),
                              },
                            ],
                          });
                        },
                        'Venta registrada. Registra el pago por separado.',
                      )
                    }
                  >
                    <Select label="Servicio" name="service">
                      <option value="">Seleccionar</option>
                      {liveServices.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} · {fmt(s.activeVersion.price.amount, currency)}
                        </option>
                      ))}
                    </Select>
                    <Field
                      label="Tasa de impuesto (%)"
                      name="taxRate"
                      type="number"
                      min={0}
                      max={100}
                      step="0.01"
                    />
                    <Select label="Tratamiento del precio" name="taxMode">
                      <option value="">Seleccionar</option>
                      <option value="inclusive">El precio incluye impuesto</option>
                      <option value="exclusive">Agregar impuesto al precio</option>
                    </Select>
                    <p className="bt-tagline">
                      Indica la tasa aplicable a tu venta. Se crea una venta pendiente de pago, no
                      un cobro ni factura fiscal.
                    </p>
                    <Submit busy={busy || !liveServices.length}>Crear venta</Submit>
                  </form>
                </Panel>
              )}
              {!!workspace.deposits?.length && (
                <Panel title="Citas con anticipo">
                  <p>Consulta el estado del anticipo antes de atender o cobrar una cita.</p>
                  <Rows headers={['Cita', 'Anticipo', 'Saldo', 'Estado', 'Acción']} empty={false}>
                    {workspace.deposits.map((d) => (
                      <tr key={d.appointmentId}>
                        <td>{new Date(d.startAt).toLocaleString('es-MX')}</td>
                        <td>{fmt(d.creditMinor, d.currency)}</td>
                        <td>
                          {fmt(String(Number(d.totalMinor) - Number(d.creditMinor)), d.currency)}
                        </td>
                        <td>
                          <strong>
                            {d.refundRequested && d.state === 'review'
                              ? 'Devolución por verificar'
                              : (depositStatus[d.state] ?? 'Estado desconocido')}
                          </strong>
                          {d.liveMode === false && <small className="bt-tagline"> · Prueba</small>}
                        </td>
                        <td>
                          {role === 'owner' && !['expired', 'refunded'].includes(d.state) && (
                            <form
                              onSubmit={(e) =>
                                void run(
                                  e,
                                  async () => {
                                    const result = await request<{
                                      state: string;
                                      needsProviderReview?: boolean;
                                    }>('/bookings/deposit-recovery', 'POST', {
                                      appointmentId: d.appointmentId,
                                    });
                                    if (result.needsProviderReview)
                                      throw new Error(
                                        'Stripe aún no permite verificar la sesión; el horario permanece retenido.',
                                      );
                                  },
                                  'Consulta con Stripe completada. Revisa el estado actualizado.',
                                )
                              }
                            >
                              <Submit busy={busy}>Verificar con Stripe</Submit>
                            </form>
                          )}
                        </td>
                      </tr>
                    ))}
                  </Rows>
                  {role === 'owner' &&
                    workspace.deposits.some(
                      (d) =>
                        d.liveMode === false &&
                        d.appointmentStatus === 'confirmed' &&
                        (d.state === 'paid' ||
                          (d.state === 'review' && d.refundRequested && !d.refundSubmitted)),
                    ) && (
                      <form
                        className="bt-stack bt-card"
                        onSubmit={(e) =>
                          void run(
                            e,
                            async (f) => {
                              await request<{ state: string }>('/bookings/deposit-refund', 'POST', {
                                appointmentId: txt(f, 'appointment'),
                                reason: txt(f, 'reason'),
                                confirmed: f.get('confirmed') === 'on',
                              });
                            },
                            'Solicitud revisada por Stripe. Consulta el estado actualizado de la devolución.',
                          )
                        }
                      >
                        <h3>Devolver anticipo de prueba</h3>
                        <p>
                          Solo citas no atendidas y sin venta. La cita no se libera hasta que Stripe
                          confirme la devolución completa. No se mueve dinero real.
                        </p>
                        <label>
                          Cita{' '}
                          <select name="appointment" required>
                            <option value="">Seleccionar</option>
                            {workspace.deposits
                              .filter(
                                (d) =>
                                  d.liveMode === false &&
                                  d.appointmentStatus === 'confirmed' &&
                                  (d.state === 'paid' ||
                                    (d.state === 'review' &&
                                      d.refundRequested &&
                                      !d.refundSubmitted)),
                              )
                              .map((d) => (
                                <option value={d.appointmentId} key={d.appointmentId}>
                                  {new Date(d.startAt).toLocaleString('es-MX')} ·{' '}
                                  {fmt(d.creditMinor, d.currency)} · {d.appointmentId.slice(0, 8)}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label>
                          Motivo{' '}
                          <select required name="reason">
                            <option value="">Seleccionar</option>
                            <option value="customer_request">Solicitud del cliente</option>
                            <option value="shop_cancellation">Cancelación de la barbería</option>
                            <option value="duplicate">Pago duplicado</option>
                          </select>
                        </label>
                        <label>
                          <input type="checkbox" name="confirmed" required /> Confirmo que quiero
                          solicitar la devolución del anticipo completo y cancelar la cita.
                        </label>
                        <Submit busy={busy}>Solicitar devolución de prueba</Submit>
                      </form>
                    )}
                  {workspace.deposits.some(
                    (d) =>
                      d.state === 'paid' &&
                      ['checked_in', 'in_service', 'completed'].includes(d.appointmentStatus),
                  ) && (
                    <form
                      className="bt-stack"
                      onSubmit={(e) =>
                        void run(
                          e,
                          (f) =>
                            request('/sales/deposit-checkout', 'POST', {
                              appointmentId: txt(f, 'appointment'),
                              taxRateBps: money(f.get('taxRate')),
                            }),
                          'Anticipo aplicado. Registra únicamente el saldo que falta.',
                        )
                      }
                    >
                      <label>
                        Cita con anticipo verificado
                        <select required name="appointment">
                          <option value="">Seleccionar</option>
                          {workspace.deposits
                            .filter(
                              (d) =>
                                d.state === 'paid' &&
                                ['checked_in', 'in_service', 'completed'].includes(
                                  d.appointmentStatus,
                                ),
                            )
                            .map((d) => (
                              <option key={d.appointmentId} value={d.appointmentId}>
                                {new Date(d.startAt).toLocaleString('es-MX')} ·{' '}
                                {fmt(d.creditMinor, d.currency)} · {d.appointmentId.slice(0, 8)}
                              </option>
                            ))}
                        </select>
                      </label>
                      <label>
                        Impuesto incluido en el precio (%){' '}
                        <input
                          name="taxRate"
                          type="number"
                          min="0"
                          max="100"
                          step="0.01"
                          required
                        />
                      </label>
                      <p>
                        No vuelvas a cobrar el anticipo. Stripe se consulta antes de aplicar el
                        crédito.
                      </p>
                      <Submit busy={busy}>Aplicar anticipo y crear venta</Submit>
                    </form>
                  )}
                </Panel>
              )}
              <Panel title="Ventas registradas">
                <Rows
                  headers={['Fecha', 'Total', 'Pagado', 'Estado']}
                  empty={!workspace.sales?.length}
                >
                  {workspace.sales?.map((s) => (
                    <tr key={s.id}>
                      <td>{new Date(s.occurredAt).toLocaleString('es-MX')}</td>
                      <td>{fmt(s.totalMinor, s.currency)}</td>
                      <td>{fmt(s.paidMinor, s.currency)}</td>
                      <td>{s.status}</td>
                    </tr>
                  ))}
                </Rows>
              </Panel>
              <Panel title="Registrar un pago recibido">
                <form
                  className="bt-stack"
                  onSubmit={(e) =>
                    void run(
                      e,
                      (f) => {
                        const sale = workspace.sales?.find((s) => s.id === txt(f, 'sale'));
                        if (!sale) throw new Error('Venta no disponible.');
                        const method = txt(f, 'method');
                        const cash = txt(f, 'cash');
                        if (method === 'cash' && !cash) throw new Error('Selecciona caja abierta.');
                        return request(
                          `/sales/${sale.id}/payments`,
                          'POST',
                          {
                            method,
                            amountMinor: money(f.get('amount')),
                            currency: sale.currency,
                            ...(method === 'cash'
                              ? { cashSessionId: cash }
                              : { providerRef: txt(f, 'reference') }),
                          },
                          true,
                        );
                      },
                      'Pago registrado en el sistema.',
                    )
                  }
                >
                  <Select label="Venta pendiente" name="sale">
                    <option value="">Seleccionar</option>
                    {workspace.sales
                      ?.filter(
                        (s) => s.status === 'open' && BigInt(s.totalMinor) > BigInt(s.paidMinor),
                      )
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.id.slice(0, 8)} ·{' '}
                          {fmt(BigInt(s.totalMinor) - BigInt(s.paidMinor), s.currency)}
                        </option>
                      ))}
                  </Select>
                  <Select label="Método" name="method">
                    <option value="cash">Efectivo</option>
                    <option value="transfer">Transferencia recibida</option>
                    <option value="card_tokenized">Tarjeta cobrada externamente</option>
                  </Select>
                  <Select label="Caja (efectivo)" name="cash" required={false}>
                    <option value="">Seleccionar caja</option>
                    {currentCash.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.drawerCode}
                      </option>
                    ))}
                  </Select>
                  <Field
                    label="Importe recibido"
                    name="amount"
                    type="number"
                    min="0.01"
                    step="0.01"
                  />
                  <Field label="Referencia externa (si aplica)" name="reference" required={false} />
                  <p className="bt-tagline">
                    Registra un pago ya recibido. No realiza cargos a tarjetas.
                  </p>
                  <Submit busy={busy}>Registrar pago</Submit>
                </form>
              </Panel>
            </>
          )}
          {section === 'inventory' && workspace && (
            <>
              <Panel title="Existencias">
                <label className="bt-field">
                  Almacén
                  <select
                    className="bt-input"
                    value={locationId}
                    onChange={(e) => setLocationId(e.target.value)}
                  >
                    <option value="">Elegir almacén</option>
                    {workspace.locations?.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>
                <Rows
                  headers={['SKU / Producto', 'Existencias', 'Mínimo', 'En tránsito']}
                  empty={!stock.length}
                >
                  {stock.map((s) => (
                    <tr key={s.stockItemId}>
                      <td>
                        {s.sku} · {s.name}
                      </td>
                      <td>{s.onHandQuantity}</td>
                      <td>{s.reorderPoint}</td>
                      <td>{s.inTransitIncoming}</td>
                    </tr>
                  ))}
                </Rows>
              </Panel>
              {isOwner && (
                <>
                  <Panel title="Crear almacén">
                    <form
                      className="bt-stack"
                      onSubmit={(e) =>
                        void run(e, (f) =>
                          request('/inventory/setup', 'POST', {
                            kind: 'location',
                            branchId,
                            code: txt(f, 'code'),
                            name: txt(f, 'name'),
                          }),
                        )
                      }
                    >
                      <Field label="Código" name="code" pattern="[a-z0-9][a-z0-9_-]{1,39}" />
                      <Field label="Nombre" name="name" />
                      <Submit busy={busy}>Crear almacén</Submit>
                    </form>
                  </Panel>
                  <Panel title="Registrar producto">
                    <form
                      className="bt-stack"
                      onSubmit={(e) =>
                        void run(e, (f) =>
                          request('/inventory/setup', 'POST', {
                            kind: 'item',
                            branchId,
                            sku: txt(f, 'sku'),
                            name: txt(f, 'name'),
                            itemKind: txt(f, 'kind'),
                            reorderPoint: Number(f.get('reorder')),
                            unitCostMinor: money(f.get('cost')),
                            currency,
                          }),
                        )
                      }
                    >
                      <Field label="SKU" name="sku" pattern="[A-Za-z0-9][A-Za-z0-9_.-]{1,49}" />
                      <Field label="Nombre" name="name" />
                      <Select label="Tipo" name="kind">
                        <option value="consumable">Insumo</option>
                        <option value="retail_product">Producto de venta</option>
                      </Select>
                      <Field
                        label="Existencia mínima"
                        name="reorder"
                        type="number"
                        min={0}
                        step="1"
                      />
                      <Field label="Costo unitario" name="cost" type="number" min={0} step="0.01" />
                      <Submit busy={busy}>Registrar producto</Submit>
                    </form>
                  </Panel>
                </>
              )}
              {locationId && (
                <Panel title="Registrar movimiento">
                  <form
                    className="bt-stack"
                    onSubmit={(e) =>
                      void run(e, (f) =>
                        request(
                          '/inventory/movements',
                          'POST',
                          {
                            locationId,
                            stockItemId: txt(f, 'item'),
                            movementType: txt(f, 'type'),
                            quantityDelta: Number(f.get('quantity')),
                            reason: txt(f, 'reason'),
                          },
                          true,
                        ),
                      )
                    }
                  >
                    <Select label="Producto" name="item">
                      <option value="">Seleccionar</option>
                      {stock.map((s) => (
                        <option key={s.stockItemId} value={s.stockItemId}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                    <Select label="Tipo de movimiento" name="type">
                      <option value="receipt">Recepción</option>
                      <option value="adjustment">Ajuste</option>
                    </Select>
                    <Field
                      label="Cantidad (+ entrada / − salida)"
                      name="quantity"
                      type="number"
                      step="1"
                    />
                    <Field label="Motivo" name="reason" />
                    <Submit busy={busy || !stock.length}>Guardar movimiento</Submit>
                  </form>
                </Panel>
              )}
            </>
          )}
          {section === 'commissions' && workspace && (
            <>
              <Panel title="Comisiones registradas">
                <Rows
                  headers={['Barbero', 'Importe', 'Estado', 'Fecha']}
                  empty={!workspace.calculations?.length}
                >
                  {workspace.calculations?.map((c) => (
                    <tr key={c.id}>
                      <td>{c.barber}</td>
                      <td>{fmt(c.amountMinor, c.currency)}</td>
                      <td>{c.status}</td>
                      <td>{new Date(c.createdAt).toLocaleDateString('es-MX')}</td>
                    </tr>
                  ))}
                </Rows>
              </Panel>
              <Panel title="Liquidaciones">
                <Rows headers={['Periodo', 'Importe', 'Estado']} empty={!workspace.batches?.length}>
                  {workspace.batches?.map((b) => (
                    <tr key={b.id}>
                      <td>
                        {new Date(b.periodStart).toLocaleDateString('es-MX')} –{' '}
                        {new Date(b.periodEnd).toLocaleDateString('es-MX')}
                      </td>
                      <td>{fmt(b.totalMinor, b.currency)}</td>
                      <td>{b.status}</td>
                    </tr>
                  ))}
                </Rows>
              </Panel>
              {isOwner && (
                <Panel title="Nuevo plan de comisión">
                  <form
                    className="bt-stack"
                    onSubmit={(e) =>
                      void run(e, (f) =>
                        request('/commission-plans', 'POST', {
                          code: 'plan-' + crypto.randomUUID(),
                          name: txt(f, 'name'),
                          scopeType: 'branch',
                          branchId,
                          baseType: 'net_of_tax',
                          formulaType: 'percentage',
                          rateBps: money(f.get('rate')),
                          currency,
                        }),
                      )
                    }
                  >
                    <Field label="Nombre del plan" name="name" />
                    <Field
                      label="Porcentaje (%)"
                      name="rate"
                      type="number"
                      min={0}
                      max={100}
                      step="0.01"
                    />
                    <Submit busy={busy}>Crear plan</Submit>
                  </form>
                </Panel>
              )}
            </>
          )}
          {section === 'marketing' && (
            <>
              <Panel title="Campañas registradas">
                <Rows headers={['Campaña', 'Canal', 'Estado', 'Envíos']} empty={!campaigns.length}>
                  {campaigns.map((c) => (
                    <tr key={c.id}>
                      <td>{c.name}</td>
                      <td>{c.channel}</td>
                      <td>{c.status}</td>
                      <td>{c.sentCount}</td>
                    </tr>
                  ))}
                </Rows>
              </Panel>
              <Panel title="Crear borrador de campaña">
                <form
                  className="bt-stack"
                  onSubmit={(e) =>
                    void run(
                      e,
                      (f) =>
                        request('/marketing/campaigns', 'POST', {
                          name: txt(f, 'name'),
                          channel: txt(f, 'channel'),
                          subjectA: txt(f, 'subject'),
                          ...(txt(f, 'segment') ? { segment: txt(f, 'segment') } : {}),
                        }),
                      'Borrador guardado. No se han enviado mensajes.',
                    )
                  }
                >
                  <Field label="Nombre" name="name" />
                  <Select label="Canal" name="channel">
                    <option value="email">Correo</option>
                    <option value="whatsapp">WhatsApp</option>
                    <option value="sms">SMS</option>
                    <option value="push">Push</option>
                  </Select>
                  <Field label="Asunto" name="subject" />
                  <Field label="Segmento" name="segment" required={false} />
                  <Submit busy={busy}>Guardar borrador</Submit>
                </form>
              </Panel>
            </>
          )}
          {section === 'messaging' && workspace && (
            <>
              <Panel title="Historial de avisos">
                <Rows
                  headers={['Canal', 'Destinatario', 'Estado', 'Intentos']}
                  empty={!workspace.messages?.length}
                >
                  {workspace.messages?.map((m) => (
                    <tr key={m.id}>
                      <td>{m.channel}</td>
                      <td>{m.recipient}</td>
                      <td>{m.status}</td>
                      <td>{m.attempts}</td>
                    </tr>
                  ))}
                </Rows>
              </Panel>
              <Panel title="Plantillas activas">
                <Rows
                  headers={['Código', 'Canal', 'Propósito', 'Versión']}
                  empty={!workspace.templates?.length}
                >
                  {workspace.templates?.map((t) => (
                    <tr key={t.id}>
                      <td>{t.code}</td>
                      <td>{t.channel}</td>
                      <td>{t.purpose}</td>
                      <td>{t.version}</td>
                    </tr>
                  ))}
                </Rows>
              </Panel>
              <Panel title="Crear plantilla">
                <form
                  className="bt-stack"
                  onSubmit={(e) =>
                    void run(e, (f) =>
                      request('/messages/templates', 'POST', {
                        code: txt(f, 'code'),
                        channel: txt(f, 'channel'),
                        purpose: txt(f, 'purpose'),
                        locale,
                        subject: txt(f, 'subject'),
                        bodyTemplate: txt(f, 'body'),
                      }),
                    )
                  }
                >
                  <Field label="Código" name="code" pattern="[a-z0-9][a-z0-9._-]{1,63}" />
                  <Select label="Canal" name="channel">
                    <option value="email">Correo</option>
                    <option value="whatsapp">WhatsApp</option>
                    <option value="sms">SMS</option>
                  </Select>
                  <Select label="Propósito" name="purpose">
                    <option value="transactional">Transaccional</option>
                    <option value="marketing">Marketing</option>
                  </Select>
                  <Field label="Asunto" name="subject" required={false} />
                  <label className="bt-field">
                    Mensaje
                    <textarea name="body" className="bt-input" required maxLength={2000} />
                  </label>
                  <Submit busy={busy}>Guardar plantilla</Submit>
                </form>
              </Panel>
            </>
          )}
        </div>
      )}
    </section>
  );
}
