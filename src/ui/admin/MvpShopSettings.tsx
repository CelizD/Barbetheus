'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { mvpApi } from '@/ui/auth/mvp-api';

type Profile = {
  publicEnabled: boolean;
  slug: string;
  name: string;
  phone: string;
  address: string;
  logoUrl: string;
  cancellationPolicy: string;
  noShowPolicy: string;
  timeZone: string;
  currency: string;
};
type Hour = { resourceId: string | null; dayOfWeek: number; startTime: string; endTime: string };
type Closure = { id: string; resourceId: string | null; date: string; reason: string };
type Barber = { id: string; name: string };
type Settings = {
  branchId: string;
  profile: Profile;
  hours: Hour[];
  closures: Closure[];
  barbers: Barber[];
};
type Service = {
  id: string;
  name: string;
  description: string;
  category: string;
  active: boolean;
  durationMinutes: number;
  priceMinor: number;
  resourceIds: string[];
};
const days = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const categories = [
  ['haircut', 'Corte'],
  ['beard', 'Barba'],
  ['combo', 'Combo'],
  ['other', 'Otros'],
];
const priceToMinor = (input: string) => {
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(input))
    throw new Error('Precio inválido; usa hasta dos decimales.');
  const [whole, fraction = ''] = input.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
};
export function MvpShopSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [scope, setScope] = useState('');
  const [hours, setHours] = useState<Hour[]>([]);
  const [selected, setSelected] = useState('');
  const [creatingId, setCreatingId] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const refresh = useCallback(async () => {
    const me = await mvpApi<{ role: string }>('iam/me');
    if (me.role !== 'owner') throw new Error('Solo el dueño puede configurar la barbería.');
    const [next, catalog] = await Promise.all([
      mvpApi<Settings>('mvp/settings'),
      mvpApi<{ services: Service[] }>('mvp/catalog'),
    ]);
    setSettings(next);
    setServices(catalog.services);
  }, []);
  useEffect(() => {
    refresh()
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  }, [refresh]);
  useEffect(() => {
    setHours(settings?.hours.filter((item) => item.resourceId === (scope || null)) ?? []);
  }, [settings, scope]);
  async function save(path: string, payload: unknown) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await mvpApi(path, { method: 'PUT', body: JSON.stringify(payload) });
      await refresh();
      setNotice('Cambios guardados.');
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No fue posible guardar.');
      return false;
    } finally {
      setBusy(false);
    }
  }
  const service = services.find((item) => item.id === selected);
  function submitProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void save('mvp/settings', {
      action: 'profile',
      name: data.get('name'),
      phone: data.get('phone'),
      address: data.get('address'),
      logoUrl: data.get('logoUrl'),
      cancellationPolicy: data.get('cancellationPolicy'),
      noShowPolicy: data.get('noShowPolicy'),
      timeZone: data.get('timeZone'),
      currency: data.get('currency'),
    });
  }
  async function submitService(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const id = service?.id || creatingId || crypto.randomUUID();
      setCreatingId(id);
      const saved = await save('mvp/catalog', {
        id,
        name: data.get('name'),
        description: data.get('description'),
        category: data.get('category'),
        active: data.get('active') === 'on',
        durationMinutes: Number(data.get('duration')),
        priceMinor: priceToMinor(String(data.get('price'))),
        resourceIds: data.getAll('barbers'),
      });
      if (saved) {
        setSelected(id);
        setCreatingId('');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Precio inválido.');
    }
  }
  return (
    <main id="main-content" className="bt-shell bt-stack bt-mvp">
      <h1>Configuración de la barbería</h1>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {busy && <p role="status">Cargando o guardando…</p>}
      {!settings && !busy && (
        <button
          type="button"
          onClick={() => void refresh().catch((e: Error) => setError(e.message))}
        >
          Reintentar
        </button>
      )}
      {settings && (
        <>
          <section className="bt-card bt-stack">
            <h2>Datos del negocio</h2>
            <form
              className="bt-stack"
              onSubmit={submitProfile}
              key={JSON.stringify(settings.profile)}
            >
              <fieldset disabled={busy} className="bt-stack">
                <label>
                  Nombre{' '}
                  <input
                    name="name"
                    required
                    maxLength={120}
                    defaultValue={settings.profile.name}
                  />
                </label>
                <label>
                  Teléfono{' '}
                  <input
                    name="phone"
                    type="tel"
                    maxLength={40}
                    defaultValue={settings.profile.phone}
                  />
                </label>
                <label>
                  Dirección{' '}
                  <input name="address" maxLength={300} defaultValue={settings.profile.address} />
                </label>
                <label>
                  Logo (URL HTTPS){' '}
                  <input name="logoUrl" type="url" defaultValue={settings.profile.logoUrl} />
                </label>
                <label>
                  Zona horaria IANA{' '}
                  <input name="timeZone" required defaultValue={settings.profile.timeZone} />
                </label>
                <label>
                  Moneda{' '}
                  <select name="currency" defaultValue={settings.profile.currency}>
                    <option value="MXN">MXN</option>
                    <option value="USD">USD</option>
                  </select>
                </label>
                <label>
                  Política de cancelación{' '}
                  <textarea
                    name="cancellationPolicy"
                    maxLength={500}
                    defaultValue={settings.profile.cancellationPolicy}
                  />
                </label>
                <label>
                  Política de inasistencia{' '}
                  <textarea
                    name="noShowPolicy"
                    maxLength={500}
                    defaultValue={settings.profile.noShowPolicy}
                  />
                </label>
                <p>Enlace de reserva: /book/{settings.profile.slug}.</p>
                <button type="submit">Guardar datos</button>
              </fieldset>
            </form>
            <div className="bt-stack">
              <strong>
                Reserva pública: {settings.profile.publicEnabled ? 'Activa' : 'Desactivada'}
              </strong>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void save('mvp/settings', {
                    action: 'public_booking',
                    enabled: !settings.profile.publicEnabled,
                  })
                }
              >
                {settings.profile.publicEnabled
                  ? 'Desactivar reservas públicas'
                  : 'Habilitar reservas públicas'}
              </button>
              {settings.profile.publicEnabled && (
                <a href={'/book/' + settings.profile.slug} target="_blank" rel="noreferrer">
                  Abrir enlace de reserva
                </a>
              )}
            </div>
          </section>
          <section className="bt-card bt-stack">
            <h2>Horarios y descansos</h2>
            <label>
              Horario de{' '}
              <select disabled={busy} value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="">Barbería</option>
                {settings.barbers.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <p>
              Horas locales en {settings.profile.timeZone}. Un día sin intervalos se considera
              cerrado. Para dar un descanso, agrega dos intervalos separados.
            </p>
            <fieldset disabled={busy} className="bt-stack">
              {hours.map((hour, index) => (
                <div className="bt-row" key={index}>
                  <label>
                    Día{' '}
                    <select
                      value={hour.dayOfWeek}
                      onChange={(e) =>
                        setHours((items) =>
                          items.map((item, i) =>
                            i === index ? { ...item, dayOfWeek: Number(e.target.value) } : item,
                          ),
                        )
                      }
                    >
                      {days.map((day, i) => (
                        <option key={day} value={i}>
                          {day}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Entrada{' '}
                    <input
                      type="time"
                      value={hour.startTime}
                      onChange={(e) =>
                        setHours((items) =>
                          items.map((item, i) =>
                            i === index ? { ...item, startTime: e.target.value } : item,
                          ),
                        )
                      }
                    />
                  </label>
                  <label>
                    Salida{' '}
                    <input
                      type="time"
                      value={hour.endTime}
                      onChange={(e) =>
                        setHours((items) =>
                          items.map((item, i) =>
                            i === index ? { ...item, endTime: e.target.value } : item,
                          ),
                        )
                      }
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => setHours((items) => items.filter((_, i) => i !== index))}
                  >
                    Quitar intervalo
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() =>
                  setHours((items) => [
                    ...items,
                    {
                      resourceId: scope || null,
                      dayOfWeek: 1,
                      startTime: '09:00',
                      endTime: '18:00',
                    },
                  ])
                }
              >
                Agregar intervalo
              </button>
              <button
                type="button"
                onClick={() =>
                  void save('mvp/settings', {
                    action: 'hours',
                    resourceId: scope || null,
                    hours: hours.map(({ dayOfWeek, startTime, endTime }) => ({
                      dayOfWeek,
                      startTime,
                      endTime,
                    })),
                  })
                }
              >
                Guardar horario
              </button>
            </fieldset>
          </section>
          <section className="bt-card bt-stack">
            <h2>Festivos y días libres</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                void save('mvp/settings', {
                  action: 'closure',
                  id: crypto.randomUUID(),
                  resourceId: scope || null,
                  date: data.get('date'),
                  reason: data.get('reason'),
                });
              }}
            >
              <fieldset disabled={busy}>
                <legend>
                  {scope ? settings.barbers.find((b) => b.id === scope)?.name : 'Toda la barbería'}
                </legend>
                <label>
                  Fecha <input type="date" name="date" required />
                </label>
                <label>
                  Motivo <input name="reason" minLength={2} maxLength={200} required />
                </label>
                <button type="submit">Añadir día cerrado</button>
              </fieldset>
            </form>
            <ul>
              {settings.closures
                .filter((c) => c.resourceId === (scope || null))
                .map((c) => (
                  <li key={c.id}>
                    {c.date} · {c.reason}{' '}
                    <button
                      disabled={busy}
                      type="button"
                      onClick={() =>
                        void save('mvp/settings', { action: 'remove_closure', id: c.id })
                      }
                    >
                      Quitar cierre
                    </button>
                  </li>
                ))}
            </ul>
            <p>Los cambios no cancelan citas existentes; revisa la agenda si tenías reservas.</p>
          </section>
          <section className="bt-card bt-stack">
            <h2>Servicios y barberos asignados</h2>
            <label>
              Servicio{' '}
              <select
                disabled={busy}
                value={selected}
                onChange={(e) => {
                  setSelected(e.target.value);
                  setCreatingId('');
                }}
              >
                <option value="">Nuevo servicio</option>
                {services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} — {s.active ? 'Activo' : 'Inactivo'}
                  </option>
                ))}
              </select>
            </label>
            <form
              className="bt-stack"
              onSubmit={(e) => void submitService(e)}
              key={selected + '-' + JSON.stringify(service)}
            >
              <fieldset disabled={busy} className="bt-stack">
                <label>
                  Nombre{' '}
                  <input
                    name="name"
                    required
                    minLength={2}
                    maxLength={120}
                    defaultValue={service?.name ?? ''}
                  />
                </label>
                <label>
                  Descripción{' '}
                  <textarea
                    name="description"
                    maxLength={500}
                    defaultValue={service?.description ?? ''}
                  />
                </label>
                <label>
                  Categoría{' '}
                  <select name="category" defaultValue={service?.category ?? 'haircut'}>
                    {categories.map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Precio ({settings.profile.currency}){' '}
                  <input
                    name="price"
                    inputMode="decimal"
                    required
                    defaultValue={service ? (service.priceMinor / 100).toFixed(2) : ''}
                  />
                </label>
                <label>
                  Duración (minutos){' '}
                  <input
                    type="number"
                    name="duration"
                    min={1}
                    max={480}
                    required
                    defaultValue={service?.durationMinutes ?? 30}
                  />
                </label>
                <label>
                  <input type="checkbox" name="active" defaultChecked={service?.active ?? true} />{' '}
                  Activo para reservas
                </label>
                <fieldset>
                  <legend>Barberos que realizan el servicio</legend>
                  {settings.barbers.length === 0 && <p>Primero registra barberos en Equipo.</p>}
                  {settings.barbers.map((b) => (
                    <label key={b.id}>
                      <input
                        type="checkbox"
                        name="barbers"
                        value={b.id}
                        defaultChecked={service?.resourceIds.includes(b.id) ?? false}
                      />
                      {b.name}
                    </label>
                  ))}
                </fieldset>
                <button type="submit">Guardar servicio</button>
              </fieldset>
            </form>
          </section>
        </>
      )}
    </main>
  );
}
