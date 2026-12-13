'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { callBarbetheusApi, type AdminSessionCredentials } from './api-client';
import type {
  RetentionAlert,
  RetentionCustomer,
  RetentionDashboard,
  RetentionSettings,
  RetentionStatus,
} from '@/modules/crm/domain/retention';

type Props = { session: AdminSessionCredentials; locale: 'es' | 'en'; fetchImpl?: typeof fetch };
type Tab = 'alerts' | 'customers' | 'settings';
type Draft = {
  alert: RetentionAlert;
  phone: string;
  message: string;
  opened: boolean;
  confirmed: boolean;
};
type Preference = {
  customer: RetentionCustomer;
  phone: string;
  interval: string;
  consent: boolean;
  confirmed: boolean;
};
const translations = {
  es: {
    title: 'Fidelización de clientes',
    description: 'Detecta cuándo toca un nuevo corte y contacta personalmente a tus clientes.',
    manual: 'WhatsApp manual',
    alerts: 'Alertas',
    customers: 'Preferencias de clientes',
    settings: 'Configuración',
    refresh: 'Actualizar',
    loading: 'Cargando seguimiento…',
    error: 'No se pudo consultar el seguimiento.',
    empty: 'No hay clientes en este estado.',
    disabled: 'Activa el seguimiento y selecciona los servicios de corte para empezar.',
    enable: 'Activar seguimiento',
    interval: 'Frecuencia general (días)',
    service: 'Servicios que cuentan como corte',
    serviceHelp: 'Selecciona los servicios completados que reinician la fecha recomendada.',
    none: 'No hay servicios publicados. Crea un servicio en tu catálogo.',
    save: 'Guardar configuración',
    saved: 'Cambios guardados.',
    search: 'Buscar clientes',
    all: 'Todos',
    pending: 'Por contactar',
    soon: 'Próximos',
    contacted: 'Contacto confirmado',
    snoozed: 'Pospuestos',
    blocked: 'Sin WhatsApp autorizado',
    last: 'Último corte',
    days: 'días',
    frequency: 'Cada',
    branch: 'Sucursal',
    phone: 'Teléfono / WhatsApp (opcional)',
    consent: 'Autorización para recordatorios de regreso por WhatsApp',
    consentConfirm: 'Confirmo que el cliente autorizó este número y los recordatorios de regreso.',
    global: 'Usar frecuencia de la barbería',
    personal: 'Frecuencia personalizada (días)',
    edit: 'Editar preferencias',
    savePreference: 'Guardar preferencias',
    cancel: 'Cancelar',
    contactOk: 'WhatsApp autorizado',
    contactNot: 'Sin autorización',
    missing: 'Sin teléfono',
    phoneHelp:
      'Usa el código de país, por ejemplo +52 o +1. Cambiar el teléfono requiere nueva autorización.',
    prepare: 'Preparar mensaje',
    snooze: 'Posponer 7 días',
    snoozedNotice: 'Recordatorio pospuesto.',
    contactNotice: 'Contacto confirmado por ti.',
    draft: 'Mensaje para',
    draftHelp: 'Edita el borrador. WhatsApp se abrirá en otra pestaña; tú decides si lo envías.',
    open: 'Abrir WhatsApp',
    confirm: 'Confirmo que yo envié este mensaje.',
    record: 'Registrar contacto',
    notProof: 'BARBETHEUS no envía ni verifica la entrega del mensaje.',
    previous: 'Primera página',
    next: 'Siguiente página',
    searchButton: 'Buscar',
    noResults: 'Aún no hay clientes registrados en esta búsqueda.',
  },
  en: {
    title: 'Client retention',
    description: 'Identify when a haircut is due and reach out to clients personally.',
    manual: 'Manual WhatsApp',
    alerts: 'Alerts',
    customers: 'Client preferences',
    settings: 'Settings',
    refresh: 'Refresh',
    loading: 'Loading follow-ups…',
    error: 'Could not load follow-ups.',
    empty: 'No clients in this status.',
    disabled: 'Enable follow-ups and select haircut services to get started.',
    enable: 'Enable follow-ups',
    interval: 'Default frequency (days)',
    service: 'Services that count as haircuts',
    serviceHelp: 'Select completed services that reset the recommended visit date.',
    none: 'No published services. Create a service in your catalog.',
    save: 'Save settings',
    saved: 'Changes saved.',
    search: 'Search clients',
    all: 'All',
    pending: 'To contact',
    soon: 'Coming due',
    contacted: 'Contact confirmed',
    snoozed: 'Snoozed',
    blocked: 'No authorized WhatsApp',
    last: 'Last haircut',
    days: 'days',
    frequency: 'Every',
    branch: 'Location',
    phone: 'Phone / WhatsApp (optional)',
    consent: 'Consent to WhatsApp return reminders',
    consentConfirm: 'I confirm the client authorized this number and return reminders.',
    global: 'Use shop frequency',
    personal: 'Custom frequency (days)',
    edit: 'Edit preferences',
    savePreference: 'Save preferences',
    cancel: 'Cancel',
    contactOk: 'WhatsApp authorized',
    contactNot: 'No consent',
    missing: 'No phone',
    phoneHelp:
      'Include the country code, e.g. +52 or +1. Changing the phone requires fresh consent.',
    prepare: 'Prepare message',
    snooze: 'Snooze 7 days',
    snoozedNotice: 'Reminder snoozed.',
    contactNotice: 'Contact confirmed by you.',
    draft: 'Message for',
    draftHelp: 'Edit the draft. WhatsApp opens in another tab; you decide whether to send it.',
    open: 'Open WhatsApp',
    confirm: 'I confirm I sent this message.',
    record: 'Record contact',
    notProof: 'BARBETHEUS does not send or verify delivery.',
    previous: 'First page',
    next: 'Next page',
    searchButton: 'Search',
    noResults: 'No clients found for this search.',
  },
};
const filters: RetentionStatus[] = ['pending', 'soon', 'contacted', 'snoozed', 'blocked'];
export function RetentionPanel({ session, locale, fetchImpl }: Props) {
  const t = translations[locale];
  const [tab, setTab] = useState<Tab>('alerts');
  const [data, setData] = useState<RetentionDashboard | null>(null);
  const [settings, setSettings] = useState<RetentionSettings | null>(null);
  const [filter, setFilter] = useState<'all' | RetentionStatus>('all');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [after, setAfter] = useState<string | undefined>();
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [preference, setPreference] = useState<Preference | null>(null);
  const tenantId = session.tenantId,
    bearerToken = session.bearerToken,
    branchId = session.branchId;
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    setData(null);
    const params = {
      view: tab === 'customers' ? 'customers' : 'alerts',
      filter,
      query,
      ...(after ? { after } : {}),
    };
    void callBarbetheusApi<RetentionDashboard>({
      path: '/customers/retention',
      method: 'POST',
      body: params,
      locale,
      session: {
        tenantId,
        ...(bearerToken ? { bearerToken } : {}),
        ...(branchId ? { branchId } : {}),
      },
      ...(fetchImpl ? { fetchImpl } : {}),
    })
      .then((r) => {
        if (!alive) return;
        if (!r.ok || !r.data) {
          setError(r.errorMessage ?? t.error);
          return;
        }
        setData(r.data);
        setSettings(r.data.settings);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [
    tenantId,
    bearerToken,
    branchId,
    locale,
    fetchImpl,
    tab,
    filter,
    query,
    after,
    revision,
    t.error,
  ]);
  function changeTab(next: Tab) {
    setTab(next);
    setQuery('');
    setSearch('');
    setAfter(undefined);
    setFilter('all');
    setDraft(null);
    setPreference(null);
    setNotice('');
  }
  async function request<T>(path: string, method: 'POST' | 'PUT', body: unknown) {
    const result = await callBarbetheusApi<T>({
      path,
      method,
      body,
      locale,
      session,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    if (!result.ok || result.data === undefined) throw new Error(result.errorMessage ?? t.error);
    return result.data;
  }
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : t.error);
    } finally {
      setBusy(false);
    }
  }
  function refresh() {
    setDraft(null);
    setPreference(null);
    setRevision((v) => v + 1);
  }
  function edit(c: RetentionCustomer) {
    setDraft(null);
    setPreference({
      customer: c,
      phone: c.phone ?? '',
      interval: c.intervalDays?.toString() ?? '',
      consent: c.marketingConsent,
      confirmed: false,
    });
  }
  function saveSettings(e: FormEvent) {
    e.preventDefault();
    if (!settings) return;
    void run(async () => {
      await request('/customers/retention/settings', 'PUT', settings);
      setNotice(t.saved);
      refresh();
    });
  }
  function savePreference(e: FormEvent) {
    e.preventDefault();
    if (!preference) return;
    const p = preference,
      changedPhone = p.phone.trim() !== (p.customer.phone ?? '');
    void run(async () => {
      await request('/customers/retention/preference', 'PUT', {
        customerId: p.customer.id,
        expectedVersion: p.customer.version,
        intervalDays: p.interval ? Number(p.interval) : null,
        ...(changedPhone ? { phone: p.phone.trim() || null } : {}),
        marketingConsent: p.consent,
        consentConfirmed: p.confirmed,
      });
      setNotice(t.saved);
      refresh();
    });
  }
  function prepare(alert: RetentionAlert) {
    setPreference(null);
    setDraft(null);
    void run(async () => {
      const response = await request<{ phone: string; message: string }>(
        '/customers/retention/action',
        'POST',
        {
          action: 'prepare',
          customerId: alert.id,
          appointmentId: alert.appointmentId,
        },
      );
      if (!/^(52[0-9]{10}|1[0-9]{10})$/.test(response.phone)) throw new Error(t.error);
      setDraft({
        alert,
        phone: response.phone,
        message: response.message,
        opened: false,
        confirmed: false,
      });
    });
  }
  function followup(alert: RetentionAlert, action: 'contacted' | 'snooze') {
    void run(async () => {
      await request('/customers/retention/action', 'POST', {
        action,
        customerId: alert.id,
        appointmentId: alert.appointmentId,
        ...(action === 'contacted' ? { confirmed: true } : { days: 7 }),
      });
      setNotice(action === 'contacted' ? t.contactNotice : t.snoozedNotice);
      refresh();
    });
  }
  const isoDate = (date: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-MX' : 'en-US', {
      dateStyle: 'medium',
      timeZone: 'UTC',
    }).format(new Date(date + 'T00:00:00Z'));
  const needConfirmation =
    preference?.consent &&
    (!preference.customer.marketingConsent ||
      preference.phone.trim() !== (preference.customer.phone ?? ''));
  return (
    <section className="bt-retention" aria-labelledby="retention-title">
      <header className="bt-retention-header">
        <div>
          <h2 id="retention-title">{t.title}</h2>
          <p>{t.description}</p>
        </div>
        <span className="bt-retention-chip">{t.manual}</span>
      </header>
      <nav className="bt-retention-tabs" aria-label={t.title}>
        {(['alerts', 'customers', 'settings'] as const).map((v) => (
          <button
            key={v}
            type="button"
            className="bt-retention-tab"
            aria-pressed={tab === v}
            disabled={busy}
            onClick={() => changeTab(v)}
          >
            {t[v]}
          </button>
        ))}
        <button className="bt-btn" type="button" disabled={busy || loading} onClick={refresh}>
          {t.refresh}
        </button>
      </nav>
      {loading && (
        <p className="bt-owner-notice" role="status">
          {t.loading}
        </p>
      )}
      {error && (
        <p className="bt-alert" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="bt-owner-notice" role="status">
          {notice}
        </p>
      )}
      {data && tab === 'settings' && settings && (
        <form className="bt-retention-form" onSubmit={saveSettings}>
          <label className="bt-retention-check">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })}
            />
            {t.enable}
          </label>
          <label className="bt-field">
            <span>{t.interval}</span>
            <input
              type="number"
              min={1}
              max={365}
              required
              className="bt-input"
              value={Number.isNaN(settings.intervalDays) ? '' : settings.intervalDays}
              onChange={(e) => setSettings({ ...settings, intervalDays: e.target.valueAsNumber })}
            />
          </label>
          <fieldset className="bt-retention-services">
            <legend>{t.service}</legend>
            <p>{t.serviceHelp}</p>
            {data.services.length === 0 && <p>{t.none}</p>}
            {data.services.map((s) => (
              <label key={s.id} className="bt-retention-check">
                <input
                  type="checkbox"
                  checked={settings.serviceIds.includes(s.id)}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      serviceIds: e.target.checked
                        ? [...settings.serviceIds, s.id]
                        : settings.serviceIds.filter((id) => id !== s.id),
                    })
                  }
                />
                {s.name}
                {s.status !== 'published' ? ' (' + s.status + ')' : ''}
              </label>
            ))}
          </fieldset>
          <button
            type="submit"
            className="bt-btn bt-btn-primary"
            disabled={busy || (!settings.serviceIds.length && settings.enabled)}
          >
            {t.save}
          </button>
        </form>
      )}
      {data && tab === 'alerts' && !data.settings.enabled && (
        <div className="bt-retention-empty">
          <p>{t.disabled}</p>
          <button
            className="bt-btn bt-btn-primary"
            type="button"
            onClick={() => changeTab('settings')}
          >
            {t.settings}
          </button>
        </div>
      )}
      {data && ((tab === 'alerts' && data.settings.enabled) || tab === 'customers') && (
        <>
          {tab === 'alerts' && (
            <div className="bt-retention-stats" aria-label={t.alerts}>
              {filters.map((f) => (
                <button
                  type="button"
                  key={f}
                  aria-pressed={filter === f}
                  onClick={() => {
                    setFilter(filter === f ? 'all' : f);
                    setAfter(undefined);
                    setDraft(null);
                    setPreference(null);
                  }}
                  disabled={busy}
                >
                  <strong>{data.counts[f]}</strong>
                  <span>{t[f]}</span>
                </button>
              ))}
            </div>
          )}
          <form
            className="bt-retention-search"
            onSubmit={(e) => {
              e.preventDefault();
              setAfter(undefined);
              setQuery(search);
              setDraft(null);
              setPreference(null);
            }}
          >
            <label className="bt-field">
              <span>{t.search}</span>
              <input
                className="bt-input"
                type="search"
                value={search}
                maxLength={120}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            {tab === 'alerts' && (
              <label className="bt-field">
                <span>{t.alerts}</span>
                <select
                  className="bt-input"
                  value={filter}
                  disabled={busy}
                  onChange={(e) => {
                    setFilter(e.target.value as 'all' | RetentionStatus);
                    setAfter(undefined);
                    setDraft(null);
                    setPreference(null);
                  }}
                >
                  <option value="all">{t.all}</option>
                  {filters.map((f) => (
                    <option key={f} value={f}>
                      {t[f]}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button className="bt-btn" disabled={busy} type="submit">
              {t.searchButton}
            </button>
          </form>
          {tab === 'alerts' && (
            <div className="bt-retention-list">
              {data.alerts.length === 0 && <p className="bt-retention-empty">{t.empty}</p>}
              {data.alerts.map((a) => (
                <article key={a.id} className="bt-retention-item">
                  <div className="bt-retention-avatar" aria-hidden="true">
                    {a.fullName.trim().slice(0, 2).toUpperCase()}
                  </div>
                  <div className="bt-retention-detail">
                    <h3>{a.fullName}</h3>
                    <p>
                      {t.last}: {isoDate(a.lastVisitDate)} · {a.branchName}
                    </p>
                    <p>
                      <strong>
                        {a.daysSince} {t.days}
                      </strong>{' '}
                      · {t.frequency} {a.recommendedInterval} {t.days}
                    </p>
                  </div>
                  <span className={'bt-retention-status bt-retention-' + a.status}>
                    {t[a.status]}
                  </span>
                  <div className="bt-retention-actions">
                    {!['contacted', 'snoozed'].includes(a.status) && a.contactAvailable && (
                      <button
                        type="button"
                        className="bt-btn bt-btn-primary"
                        disabled={busy}
                        onClick={() => prepare(a)}
                      >
                        {t.prepare}
                      </button>
                    )}
                    {!['contacted', 'snoozed'].includes(a.status) && (
                      <button
                        type="button"
                        className="bt-btn"
                        disabled={busy}
                        onClick={() => followup(a, 'snooze')}
                      >
                        {t.snooze}
                      </button>
                    )}
                    <button
                      type="button"
                      className="bt-btn"
                      disabled={busy}
                      onClick={() => edit(a)}
                    >
                      {t.edit}
                    </button>
                  </div>
                  {a.snoozedUntil && a.status === 'snoozed' && (
                    <small className="bt-retention-meta">
                      {new Date(a.snoozedUntil).toLocaleString(locale === 'es' ? 'es-MX' : 'en-US')}
                    </small>
                  )}
                  {a.contactedAt && (
                    <small className="bt-retention-meta">
                      {new Date(a.contactedAt).toLocaleString(locale === 'es' ? 'es-MX' : 'en-US')}
                    </small>
                  )}
                </article>
              ))}
            </div>
          )}
          {tab === 'customers' && (
            <div className="bt-retention-list">
              {data.customers.length === 0 && <p className="bt-retention-empty">{t.noResults}</p>}
              {data.customers.map((c) => (
                <article className="bt-retention-item" key={c.id}>
                  <div className="bt-retention-detail">
                    <h3>{c.fullName}</h3>
                    <p>
                      {c.phone ?? t.missing} · {c.marketingConsent ? t.contactOk : t.contactNot}
                    </p>
                    <p>
                      {c.intervalDays === null
                        ? t.global
                        : t.frequency + ' ' + c.intervalDays + ' ' + t.days}
                    </p>
                  </div>
                  <button type="button" className="bt-btn" disabled={busy} onClick={() => edit(c)}>
                    {t.edit}
                  </button>
                </article>
              ))}
            </div>
          )}
          <div className="bt-retention-actions">
            {after && (
              <button
                type="button"
                className="bt-btn"
                disabled={busy}
                onClick={() => {
                  setAfter(undefined);
                  setPreference(null);
                  setDraft(null);
                }}
              >
                {t.previous}
              </button>
            )}
            {data.nextCursor && (
              <button
                type="button"
                className="bt-btn"
                disabled={busy}
                onClick={() => {
                  setAfter(data.nextCursor ?? undefined);
                  setPreference(null);
                  setDraft(null);
                }}
              >
                {t.next}
              </button>
            )}
          </div>
        </>
      )}
      {preference && (
        <form className="bt-retention-editor bt-retention-form" onSubmit={savePreference}>
          <h3>
            {t.edit}: {preference.customer.fullName}
          </h3>
          <label className="bt-field">
            <span>{t.phone}</span>
            <input
              className="bt-input"
              type="tel"
              maxLength={25}
              value={preference.phone}
              onChange={(e) =>
                setPreference({
                  ...preference,
                  phone: e.target.value,
                  consent: false,
                  confirmed: false,
                })
              }
            />
          </label>
          <p>{t.phoneHelp}</p>
          <label className="bt-field">
            <span>{t.personal}</span>
            <input
              className="bt-input"
              type="number"
              min={1}
              max={365}
              placeholder={t.global}
              value={preference.interval}
              onChange={(e) => setPreference({ ...preference, interval: e.target.value })}
            />
          </label>
          <label className="bt-retention-check">
            <input
              type="checkbox"
              checked={preference.consent}
              onChange={(e) =>
                setPreference({ ...preference, consent: e.target.checked, confirmed: false })
              }
            />
            {t.consent}
          </label>
          {needConfirmation && (
            <label className="bt-retention-check">
              <input
                type="checkbox"
                required
                checked={preference.confirmed}
                onChange={(e) => setPreference({ ...preference, confirmed: e.target.checked })}
              />
              {t.consentConfirm}
            </label>
          )}
          <div className="bt-retention-actions">
            <button type="submit" className="bt-btn bt-btn-primary" disabled={busy}>
              {t.savePreference}
            </button>
            <button
              type="button"
              className="bt-btn"
              disabled={busy}
              onClick={() => setPreference(null)}
            >
              {t.cancel}
            </button>
          </div>
        </form>
      )}
      {draft && (
        <section className="bt-retention-editor bt-retention-form" aria-label={t.draft}>
          <h3>
            {t.draft} {draft.alert.fullName}
          </h3>
          <p>{t.draftHelp}</p>
          <label className="bt-field">
            <span>{t.draft}</span>
            <textarea
              className="bt-input"
              rows={5}
              maxLength={1000}
              value={draft.message}
              onChange={(e) =>
                setDraft({ ...draft, message: e.target.value, opened: false, confirmed: false })
              }
            />
          </label>
          {draft.message.trim() && (
            <a
              className="bt-btn bt-retention-whatsapp"
              href={'https://wa.me/' + draft.phone + '?text=' + encodeURIComponent(draft.message)}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
              onClick={() => setDraft({ ...draft, opened: true })}
            >
              {t.open}
            </a>
          )}
          {draft.opened && (
            <>
              <label className="bt-retention-check">
                <input
                  type="checkbox"
                  checked={draft.confirmed}
                  onChange={(e) => setDraft({ ...draft, confirmed: e.target.checked })}
                />
                {t.confirm}
              </label>
              <button
                className="bt-btn bt-btn-primary"
                disabled={busy || !draft.confirmed}
                type="button"
                onClick={() => followup(draft.alert, 'contacted')}
              >
                {t.record}
              </button>
            </>
          )}
          <p>{t.notProof}</p>
          <button type="button" className="bt-btn" disabled={busy} onClick={() => setDraft(null)}>
            {t.cancel}
          </button>
        </section>
      )}
    </section>
  );
}
