'use client';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { GrowthDashboard, growthActionSchema } from '@/modules/crm/application/growth-service';
import type { z } from 'zod';
import { callBarbetheusApi, type AdminSessionCredentials } from './api-client';

type Action = z.infer<typeof growthActionSchema>;
type Tab = 'overview' | 'loyalty' | 'memberships' | 'waitlist' | 'reviews' | 'margin';
const tabs: Tab[] = ['overview', 'loyalty', 'memberships', 'waitlist', 'reviews', 'margin'];
const toMinor = (value: string) => {
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(value)) return 0;
  const [major, decimal = ''] = value.split('.');
  return Number(BigInt(major!) * 100n + BigInt(decimal.padEnd(2, '0')));
};
const money = (minor: string, currency: string, locale: string) => {
  const v = BigInt(minor),
    abs = v < 0n ? -v : v;
  return (
    (v < 0n ? '−' : '') +
    currency +
    ' ' +
    new Intl.NumberFormat(locale).format(abs / 100n) +
    '.' +
    String(abs % 100n).padStart(2, '0')
  );
};
export function GrowthWorkspace({
  session,
  branchId,
  locale,
  fetchImpl,
  onNavigate,
}: {
  session: AdminSessionCredentials;
  branchId?: string;
  locale: 'es' | 'en';
  fetchImpl?: typeof fetch;
  onNavigate?: (section: 'agenda' | 'inventory' | 'pos' | 'settings' | 'crm') => void;
}) {
  const es = locale === 'es';
  const tr = (s: string, e: string) => (es ? s : e);
  const [data, setData] = useState<GrowthDashboard | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [customer, setCustomer] = useState('');
  const [service, setService] = useState('');
  const [date, setDate] = useState('');
  const [visit, setVisit] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [points, setPoints] = useState('1');
  const [rewardPoints, setRewardPoints] = useState('10');
  const [rewardName, setRewardName] = useState('');
  const [offer, setOffer] = useState('');
  const [credits, setCredits] = useState('1');
  const [price, setPrice] = useState('');
  const pending = useRef<{ customer: string; key: string } | null>(null);
  const loadVersion = useRef(0);
  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    setError('');
    const q = new URLSearchParams(branchId ? { branchId } : {});
    const result = await callBarbetheusApi<GrowthDashboard>({
      path: query ? '/owner/growth' : '/owner/growth?' + q,
      method: query ? 'POST' : 'GET',
      ...(query ? { body: { query, ...(branchId ? { branchId } : {}) } } : {}),
      session,
      locale,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    if (version !== loadVersion.current) return;
    setLoading(false);
    if (!result.ok || !result.data) {
      setData(null);
      setError(result.errorMessage ?? (locale === 'es' ? 'No se pudo cargar.' : 'Could not load.'));
      return;
    }
    setData(result.data);
    if (result.data.loyalty) {
      setEnabled(result.data.loyalty.enabled);
      setPoints(String(result.data.loyalty.pointsPerVisit));
      setRewardPoints(String(result.data.loyalty.rewardPoints));
      setRewardName(result.data.loyalty.rewardName);
    }
  }, [session, branchId, query, locale, fetchImpl]);
  useEffect(() => {
    void load();
  }, [load]);
  async function save(operation: Action) {
    if (!data || busy) return false;
    setBusy(true);
    setError('');
    setNotice('');
    const result = await callBarbetheusApi({
      path: '/owner/growth',
      method: 'POST',
      session,
      locale,
      body: { branchId: data.branch.id, operation },
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.errorMessage ?? tr('No se pudo guardar.', 'Could not save.'));
      return false;
    }
    setNotice(tr('Cambios guardados.', 'Changes saved.'));
    await load();
    return true;
  }
  const labels: Record<Tab, string> = {
    overview: tr('Avisos y retención', 'Alerts & retention'),
    loyalty: tr('Puntos y premios', 'Points & rewards'),
    memberships: tr('Membresías', 'Memberships'),
    waitlist: tr('Lista de espera', 'Waitlist'),
    reviews: tr('Encuestas', 'Surveys'),
    margin: tr('Rentabilidad', 'Profitability'),
  };
  const empty = (text: string) => <p className="bt-muted">{text}</p>;
  const chooseCustomer = (
    <>
      <label className="bt-field">
        <span className="bt-label">{tr('Buscar cliente', 'Find client')}</span>
        <input
          className="bt-input"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          maxLength={120}
        />
      </label>
      <button
        type="button"
        className="bt-btn"
        onClick={() => {
          setCustomer('');
          setQuery(search);
        }}
      >
        {tr('Buscar', 'Search')}
      </button>
      <label className="bt-field">
        <span className="bt-label">{tr('Cliente', 'Client')}</span>
        <select
          className="bt-select"
          required
          value={customer}
          onChange={(e) => {
            setCustomer(e.target.value);
            pending.current = null;
          }}
        >
          <option value="">{tr('Selecciona', 'Select')}</option>
          {data?.customers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {c.points} {tr('puntos', 'points')}
            </option>
          ))}
        </select>
      </label>
    </>
  );
  return (
    <section className="bt-stack" aria-labelledby="growth-heading">
      <header className="bt-owner-page-heading">
        <div>
          <h1 id="growth-heading">{tr('Crecimiento de tu barbería', 'Grow your barbershop')}</h1>
          <p>
            {tr(
              'Organiza las oportunidades de cada visita y haz que tus clientes regresen.',
              'Organize opportunities from every visit and bring clients back.',
            )}
          </p>
        </div>
        <button
          className="bt-btn"
          type="button"
          disabled={loading || busy}
          onClick={() => void load()}
        >
          {tr('Actualizar', 'Refresh')}
        </button>
      </header>
      <div
        className="bt-row"
        style={{ flexWrap: 'wrap' }}
        role="group"
        aria-label={tr('Secciones de crecimiento', 'Growth sections')}
      >
        {tabs.map((t) => (
          <button
            key={t}
            type="button"
            className={'bt-btn ' + (tab === t ? 'bt-btn-primary' : '')}
            aria-pressed={t === tab}
            onClick={() => {
              setTab(t);
              setNotice('');
              setError('');
            }}
          >
            {labels[t]}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="bt-card">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="bt-card">
          {notice}
        </p>
      )}
      {loading && <p role="status">{tr('Consultando información…', 'Loading information…')}</p>}
      {data && (
        <div className="bt-stack" aria-busy={loading || busy}>
          <p className="bt-label">{data.branch.name}</p>
          {tab === 'overview' && (
            <>
              <article className="bt-card bt-stack">
                <h2>{tr('Centro de avisos', 'Notification center')}</h2>
                <div className="bt-growth-grid">
                  {(
                    [
                      [
                        data.alerts.appointments,
                        tr('Citas pendientes', 'Pending appointments'),
                        'agenda',
                      ],
                      [
                        data.alerts.cancellations,
                        tr('Citas próximas canceladas', 'Upcoming cancellations'),
                        'agenda',
                      ],
                      [
                        data.alerts.inventory,
                        tr(
                          'Productos registrados en punto de reorden',
                          'Recorded stock at/below reorder point',
                        ),
                        'inventory',
                      ],
                      [data.alerts.openSales, tr('Ventas abiertas', 'Open sales'), 'pos'],
                      [
                        data.retention.due,
                        tr('Clientes con seguimiento pendiente', 'Clients due for follow-up'),
                        'crm',
                      ],
                    ] as const
                  ).map(([n, label, to]) => (
                    <div className="bt-growth-metric" key={label}>
                      <strong>{n}</strong>
                      <span>{label}</span>
                      {onNavigate && (
                        <button className="bt-btn" onClick={() => onNavigate(to)}>
                          {tr('Revisar', 'Review')}
                        </button>
                      )}
                    </div>
                  ))}
                  <div className="bt-growth-metric">
                    <span>{tr('Suscripción del negocio', 'Business subscription')}</span>
                    <strong className="bt-growth-state">
                      {data.alerts.billing ?? tr('Sin registro', 'No record')}
                    </strong>
                    {onNavigate && (
                      <button className="bt-btn" onClick={() => onNavigate('settings')}>
                        {tr('Ver suscripción', 'View subscription')}
                      </button>
                    )}
                  </div>
                </div>
              </article>
              <article className="bt-card bt-stack">
                <h2>{tr('Retención de clientes', 'Customer retention')}</h2>
                {!data.retention.enabled ? (
                  empty(
                    tr(
                      'Activa el seguimiento y selecciona los servicios de corte en Clientes.',
                      'Enable follow-up and select haircut services in Clients.',
                    ),
                  )
                ) : (
                  <>
                    <div className="bt-growth-grid">
                      {[
                        [data.retention.recurrent, tr('Recurrentes', 'Returning')],
                        [
                          data.retention.recovered,
                          tr('Volvieron después de contacto', 'Returned after contact'),
                        ],
                        [data.retention.inactive, tr('Inactivos', 'Inactive')],
                      ].map(([n, l]) => (
                        <div className="bt-growth-metric" key={l}>
                          <strong>{n}</strong>
                          <span>{l}</span>
                        </div>
                      ))}
                    </div>
                    <p>
                      {tr(
                        'Clientes atribuidos a su último corte completado; historial de servicios seleccionados en todas las sucursales. Recurrentes: 2 o más visitas. Inactivos: al menos el doble del intervalo sin próxima cita. El retorno tras contacto no demuestra causalidad.',
                        'Clients attributed to their latest completed selected service; history across all locations. Returning: 2+ visits. Inactive: at least twice the interval without an upcoming visit. Returning after contact does not prove causation.',
                      )}
                    </p>
                  </>
                )}
              </article>
            </>
          )}
          {tab === 'loyalty' && (
            <>
              <form
                className="bt-card bt-stack"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void save({
                    action: 'loyalty-settings',
                    enabled,
                    pointsPerVisit: Number(points),
                    rewardPoints: Number(rewardPoints),
                    rewardName,
                  });
                }}
              >
                <h2>{tr('Programa de fidelidad', 'Loyalty program')}</h2>
                <label>
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                  />{' '}
                  {tr('Activar programa', 'Enable program')}
                </label>
                <div className="bt-growth-grid">
                  <label className="bt-field">
                    {tr('Puntos por cita completada', 'Points per completed visit')}
                    <input
                      className="bt-input"
                      type="number"
                      min={1}
                      max={1000}
                      required
                      value={points}
                      onChange={(e) => setPoints(e.target.value)}
                    />
                  </label>
                  <label className="bt-field">
                    {tr('Puntos para canjear premio', 'Points to redeem reward')}
                    <input
                      className="bt-input"
                      type="number"
                      min={1}
                      max={100000}
                      required
                      value={rewardPoints}
                      onChange={(e) => setRewardPoints(e.target.value)}
                    />
                  </label>
                  <label className="bt-field">
                    {tr('Premio o beneficio', 'Reward or benefit')}
                    <input
                      className="bt-input"
                      minLength={2}
                      maxLength={120}
                      required
                      value={rewardName}
                      onChange={(e) => setRewardName(e.target.value)}
                    />
                  </label>
                </div>
                <button className="bt-btn bt-btn-primary" disabled={busy || loading}>
                  {tr('Guardar programa', 'Save program')}
                </button>
              </form>
              {data.loyalty?.enabled && (
                <div className="bt-growth-grid">
                  <form
                    className="bt-card bt-stack"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void save({ action: 'earn', appointmentId: visit }).then((ok) => {
                        if (ok) setVisit('');
                      });
                    }}
                  >
                    <h2>{tr('Otorgar puntos', 'Award points')}</h2>
                    <label className="bt-field">
                      {tr('Cita completada (últimas 100)', 'Completed visit (latest 100)')}
                      <select
                        className="bt-select"
                        required
                        value={visit}
                        onChange={(e) => setVisit(e.target.value)}
                      >
                        <option value="">{tr('Seleccionar', 'Select')}</option>
                        {data.eligibleVisits.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.customer} ·{' '}
                            {new Date(v.startAt).toLocaleString(es ? 'es-MX' : 'en-US', {
                              timeZone: data.branch.timeZone,
                            })}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button className="bt-btn" disabled={busy || loading || !visit}>
                      {tr('Otorgar', 'Award')}
                    </button>
                  </form>
                  <form
                    className="bt-card bt-stack"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!pending.current || pending.current.customer !== customer)
                        pending.current = { customer, key: crypto.randomUUID() };
                      void save({
                        action: 'redeem',
                        customerId: customer,
                        operationId: pending.current.key,
                      }).then((ok) => {
                        if (ok) {
                          pending.current = null;
                          setCustomer('');
                        }
                      });
                    }}
                  >
                    <h2>{tr('Canjear premio', 'Redeem reward')}</h2>
                    {chooseCustomer}
                    <p>
                      {data.loyalty.rewardName} · {data.loyalty.rewardPoints}{' '}
                      {tr('puntos', 'points')}
                    </p>
                    <p>
                      {tr(
                        'El canje registra los puntos. Entrega el beneficio en mostrador; los descuentos monetarios deben registrarse en caja.',
                        'Redemption records the points. Fulfill the benefit at the counter; monetary discounts must be recorded in POS.',
                      )}
                    </p>
                    <button
                      className="bt-btn"
                      disabled={
                        busy ||
                        loading ||
                        !customer ||
                        !data.customers.some(
                          (c) =>
                            c.id === customer &&
                            c.points >= (data.loyalty?.rewardPoints ?? Infinity),
                        )
                      }
                    >
                      {tr('Confirmar canje', 'Confirm redemption')}
                    </button>
                  </form>
                </div>
              )}
            </>
          )}
          {tab === 'memberships' && (
            <>
              <form
                className="bt-card bt-stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save({
                    action: 'membership-offer',
                    name: offer,
                    credits: Number(credits),
                    priceMinor: toMinor(price),
                  }).then((ok) => {
                    if (ok) {
                      setOffer('');
                      setPrice('');
                    }
                  });
                }}
              >
                <h2>{tr('Crear oferta mensual', 'Create monthly offer')}</h2>
                <p>
                  {tr(
                    'Configura paquetes de cortes. Crear una oferta no cobra, activa ni renueva membresías.',
                    'Configure haircut packages. Creating an offer does not charge, activate or renew memberships.',
                  )}
                </p>
                <div className="bt-growth-grid">
                  <label className="bt-field">
                    {tr('Nombre', 'Name')}
                    <input
                      className="bt-input"
                      required
                      minLength={2}
                      maxLength={120}
                      value={offer}
                      onChange={(e) => setOffer(e.target.value)}
                    />
                  </label>
                  <label className="bt-field">
                    {tr('Cortes mensuales', 'Monthly cuts')}
                    <input
                      type="number"
                      className="bt-input"
                      required
                      min={1}
                      max={100}
                      value={credits}
                      onChange={(e) => setCredits(e.target.value)}
                    />
                  </label>
                  <label className="bt-field">
                    {tr('Precio mensual', 'Monthly price')} ({data.branch.currency})
                    <input
                      className="bt-input"
                      inputMode="decimal"
                      pattern="[0-9]{1,7}([.][0-9]{1,2})?"
                      maxLength={10}
                      required
                      value={price}
                      onChange={(e) => setPrice(e.target.value)}
                    />
                    {toMinor(price) > 0 && (
                      <span>{money(String(toMinor(price)), data.branch.currency, locale)}</span>
                    )}
                  </label>
                </div>
                <button className="bt-btn bt-btn-primary" disabled={busy || loading}>
                  {tr('Crear oferta', 'Create offer')}
                </button>
              </form>
              <article className="bt-card bt-stack">
                <h2>{tr('Ofertas vigentes', 'Current offers')}</h2>
                {data.offers.length === 0
                  ? empty(tr('No hay ofertas.', 'No offers.'))
                  : data.offers.map((o) => (
                      <div className="bt-growth-row" key={o.id}>
                        <div>
                          <strong>{o.name}</strong>
                          <p>
                            {o.credits} {tr('cortes/mes', 'cuts/month')} ·{' '}
                            {money(o.priceMinor, o.currency, locale)}
                          </p>
                        </div>
                        <button
                          className="bt-btn"
                          disabled={busy || loading}
                          onClick={() => void save({ action: 'archive-offer', offerId: o.id })}
                        >
                          {tr('Archivar', 'Archive')}
                        </button>
                      </div>
                    ))}
              </article>
              <article className="bt-card bt-stack">
                <h2>{tr('Membresías registradas', 'Recorded memberships')}</h2>
                {data.memberships.length === 0
                  ? empty(tr('No hay membresías registradas.', 'No recorded memberships.'))
                  : data.memberships.map((m) => (
                      <div className="bt-growth-row" key={m.id}>
                        <div>
                          <strong>{m.customer}</strong>
                          <p>
                            {m.name} · {m.remaining} {tr('créditos restantes', 'remaining credits')}
                          </p>
                        </div>
                        <span>{m.status}</span>
                      </div>
                    ))}
              </article>
            </>
          )}
          {tab === 'waitlist' && (
            <>
              <form
                className="bt-card bt-stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save({
                    action: 'waitlist-add',
                    customerId: customer,
                    serviceId: service,
                    date,
                  }).then((ok) => {
                    if (ok) {
                      setCustomer('');
                      setDate('');
                    }
                  });
                }}
              >
                <h2>{tr('Agregar cliente a la espera', 'Add client to waitlist')}</h2>
                {chooseCustomer}
                <div className="bt-growth-grid">
                  <label className="bt-field">
                    {tr('Servicio', 'Service')}
                    <select
                      className="bt-select"
                      required
                      value={service}
                      onChange={(e) => setService(e.target.value)}
                    >
                      <option value="">{tr('Seleccionar', 'Select')}</option>
                      {data.services.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="bt-field">
                    {tr('Fecha preferida', 'Preferred date')}
                    <input
                      className="bt-input"
                      type="date"
                      required
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                    />
                  </label>
                </div>
                <button
                  className="bt-btn bt-btn-primary"
                  disabled={busy || loading || !customer || !service || !date}
                >
                  {tr('Agregar a espera', 'Add to waitlist')}
                </button>
              </form>
              <article className="bt-card bt-stack">
                <h2>{tr('Clientes en espera', 'Waiting clients')}</h2>
                <p>
                  {tr(
                    'Las cancelaciones coincidentes son oportunidades, no horarios garantizados. Confirma disponibilidad en Agenda antes de contactar o reservar.',
                    'Matching cancellations are opportunities, not guaranteed slots. Check availability in Schedule before contacting or booking.',
                  )}
                </p>
                {data.waitlist.length === 0
                  ? empty(tr('No hay clientes en espera.', 'No waiting clients.'))
                  : data.waitlist.map((w) => (
                      <div className="bt-growth-row" key={w.id}>
                        <div>
                          <strong>{w.customer}</strong>
                          <p>
                            {w.service} · {w.date}
                          </p>
                          <span>
                            {w.cancellations}{' '}
                            {tr('cancelaciones coincidentes', 'matching cancellations')}
                          </span>
                        </div>
                        <div className="bt-row">
                          {onNavigate && w.cancellations > 0 && (
                            <button className="bt-btn" onClick={() => onNavigate('agenda')}>
                              {tr('Ver agenda', 'Open schedule')}
                            </button>
                          )}
                          <button
                            className="bt-btn"
                            disabled={busy || loading}
                            onClick={() => void save({ action: 'waitlist-cancel', entryId: w.id })}
                          >
                            {tr('Quitar de espera', 'Remove')}
                          </button>
                        </div>
                      </div>
                    ))}
              </article>
            </>
          )}
          {tab === 'reviews' && (
            <article className="bt-card bt-stack">
              <h2>{tr('Opiniones de visitas verificadas', 'Verified visit feedback')}</h2>
              <p>
                {tr(
                  'Respuestas privadas de los clientes en su portal después de completar una cita.',
                  'Private customer feedback in their portal after a completed visit.',
                )}
              </p>
              {data.reviews.length === 0
                ? empty(tr('Todavía no hay respuestas verificadas.', 'No verified responses yet.'))
                : data.reviews.map((r) => (
                    <div key={r.id} className="bt-growth-row">
                      <div>
                        <strong>{r.rating}/5</strong>
                        <p style={{ overflowWrap: 'anywhere' }}>{r.comment}</p>
                      </div>
                      <span>
                        {new Date(r.createdAt).toLocaleDateString(es ? 'es-MX' : 'en-US', {
                          timeZone: data.branch.timeZone,
                        })}
                      </span>
                    </div>
                  ))}
            </article>
          )}
          {tab === 'margin' && (
            <article className="bt-card bt-stack">
              <h2>{tr('Margen registrado · 30 días', 'Recorded margin · 30 days')}</h2>
              <p>
                {tr(
                  'Ventas de servicios pagadas sin reembolso, sin impuestos, menos comisiones registradas. No incluye costos de insumos, renta u otros gastos; no equivale a utilidad neta.',
                  'Paid service sales without refunds, excluding tax, less recorded commissions. Excludes supplies, rent and other expenses; not net profit.',
                )}
              </p>
              <p>
                {data.excludedSales}{' '}
                {tr('ventas con reembolso excluidas', 'refunded sales excluded')}
              </p>
              {(['barber', 'service'] as const).map((d) => (
                <div className="bt-stack" key={d}>
                  <h3>
                    {d === 'barber'
                      ? tr('Por barbero', 'By barber')
                      : tr('Por servicio', 'By service')}
                  </h3>
                  {data.margin.filter((m) => m.dimension === d).length === 0 ? (
                    empty(tr('No hay ventas pagadas elegibles.', 'No eligible paid sales.'))
                  ) : (
                    <div className="bt-growth-table">
                      <table>
                        <thead>
                          <tr>
                            <th>{tr('Nombre', 'Name')}</th>
                            <th>{tr('Ingresos sin impuestos', 'Revenue excl. tax')}</th>
                            <th>{tr('Comisiones', 'Commission')}</th>
                            <th>{tr('Margen registrado', 'Recorded margin')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.margin
                            .filter((m) => m.dimension === d)
                            .map((m) => (
                              <tr key={m.name + m.currency}>
                                <td>{m.name}</td>
                                <td>{money(m.revenue, m.currency, locale)}</td>
                                <td>{money(m.commission, m.currency, locale)}</td>
                                <td>
                                  {money(
                                    String(BigInt(m.revenue) - BigInt(m.commission)),
                                    m.currency,
                                    locale,
                                  )}
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}
            </article>
          )}
        </div>
      )}
    </section>
  );
}
