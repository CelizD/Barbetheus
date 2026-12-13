'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { GrowthWorkspace } from './GrowthWorkspace';
import { RetentionPanel } from './RetentionPanel';
import { mvpApi } from '@/ui/auth/mvp-api';
import { loadActiveSession } from '@/ui/auth/session-store';

type Customer = {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  preferredResourceId: string | null;
  preferredBarber: string | null;
  version: number;
};
type Appointment = {
  id: string;
  startAt: string;
  endAt: string;
  status: string;
  services: string | null;
  barbers: string | null;
};
type Note = { id: string; body: string; purpose: string; visibility: string; createdAt: string };
type Detail = Customer & {
  appointments: Appointment[];
  notes: Note[];
  nextHistoryCursor: string | null;
  timeZone: string;
};
type Page = { items: Customer[]; nextCursor: string | null };
type Form = { fullName: string; email: string; phone: string; preferredResourceId: string };
const blank: Form = { fullName: '', email: '', phone: '', preferredResourceId: '' };
const statuses: Record<string, string> = {
  hold: 'Apartada',
  pending: 'Pendiente',
  confirmed: 'Confirmada',
  checked_in: 'Llegó',
  in_service: 'En servicio',
  completed: 'Completada',
  cancelled: 'Cancelada',
  no_show: 'No asistió',
  expired: 'Vencida',
};

export function MvpCustomers() {
  const [role, setRole] = useState('');
  const [showGrowth, setShowGrowth] = useState(false);
  const [showRetention, setShowRetention] = useState(false);
  const [retentionSession, setRetentionSession] =
    useState<ReturnType<typeof loadActiveSession>>(null);
  const [items, setItems] = useState<Customer[]>([]);
  const [barbers, setBarbers] = useState<{ id: string; name: string }[]>([]);
  const [search, setSearch] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(true);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const writeKey = useRef<{ payload: string; id: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const session = loadActiveSession();
    setRole(session?.roleCode ?? '');
    setRetentionSession(session);
    Promise.all([
      mvpApi<Page>('mvp/customers/search', {
        method: 'POST',
        body: JSON.stringify({ query: '' }),
        signal: controller.signal,
      }),
      mvpApi<{ id: string; name: string }[]>('mvp/customers/barbers', {
        signal: controller.signal,
      }),
    ])
      .then(([page, team]) => {
        if (controller.signal.aborted) return;
        setItems(page.items);
        setCursor(page.nextCursor);
        setBarbers(team);
        setReady(true);
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, []);

  async function getList(query: string, after?: string) {
    const page = await mvpApi<Page>('mvp/customers/search', {
      method: 'POST',
      body: JSON.stringify({ query, ...(after ? { after } : {}) }),
    });
    setItems(page.items);
    setCursor(page.nextCursor);
    setActiveQuery(query);
  }
  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await operation();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo realizar la operación.');
    } finally {
      setBusy(false);
    }
  }
  function getKey(path: string, payload: unknown) {
    const serialized = path + ':' + JSON.stringify(payload);
    const previous = writeKey.current;
    if (previous && previous.payload === serialized) return previous.id;
    const id = crypto.randomUUID();
    writeKey.current = { payload: serialized, id };
    return id;
  }
  async function loadDetail(id: string) {
    const value = await mvpApi<Detail>('mvp/customers/' + id);
    setDetail(value);
    setForm({
      fullName: value.fullName,
      email: value.email ?? '',
      phone: value.phone ?? '',
      preferredResourceId: value.preferredResourceId ?? '',
    });
    setEditing(false);
  }
  function startNew() {
    setDetail(null);
    setForm(blank);
    setEditing(true);
    setError('');
    setNotice('');
    writeKey.current = null;
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const path = 'mvp/customers' + (detail ? '/' + detail.id : '');
    const payload = {
      fullName: form.fullName,
      email: form.email.trim() || null,
      phone: form.phone.trim() || null,
      preferredResourceId: form.preferredResourceId || null,
      ...(detail ? { expectedVersion: detail.version } : {}),
    };
    await run(async () => {
      const result = await mvpApi<Customer>(path, {
        method: detail ? 'PATCH' : 'POST',
        body: JSON.stringify(payload),
        headers: { 'Idempotency-Key': getKey(path, payload) },
      });
      writeKey.current = null;
      await loadDetail(result.id);
      await getList(activeQuery);
      setNotice('Ficha guardada.');
    });
  }
  async function saveNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail) return;
    const element = event.currentTarget;
    const fields = new FormData(element);
    const path = 'mvp/customers/' + detail.id + '/notes';
    const payload = {
      body: String(fields.get('body') ?? ''),
      purpose: String(fields.get('purpose') ?? ''),
      visibility: String(fields.get('visibility') ?? 'staff'),
    };
    await run(async () => {
      await mvpApi(path, {
        method: 'POST',
        body: JSON.stringify(payload),
        headers: { 'Idempotency-Key': getKey(path, payload) },
      });
      writeKey.current = null;
      element.reset();
      await loadDetail(detail.id);
      setNotice('Nota registrada.');
    });
  }
  const format = (value: string) =>
    new Intl.DateTimeFormat('es-MX', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: detail?.timeZone ?? 'UTC',
    }).format(new Date(value));

  return (
    <main id="main-content" className="bt-mvp mx-auto max-w-6xl p-4 space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">Clientes</h1>
        <p>Fichas, preferencias e historial de citas de tu barbería.</p>
        <Link href={role === 'receptionist' ? '/reception' : '/admin'}>Volver a agenda</Link>
      </header>
      {error && (
        <p role="alert">
          {error} {editing ? 'Si el contacto ya existe, búscalo antes de crear otra ficha.' : ''}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {busy && <p role="status">Cargando…</p>}
      {!ready && !busy && (
        <p>No se pudo acceder al CRM. Inicia sesión con el perfil de dueño o recepción.</p>
      )}
      {ready && (
        <>
          {role === 'owner' && retentionSession && (
            <section>
              <button
                type="button"
                className="bt-btn"
                aria-expanded={showRetention}
                onClick={() => setShowRetention((v) => !v)}
              >
                Fidelización de clientes
              </button>
              {showRetention && <RetentionPanel session={retentionSession} locale="es" />}
              <button
                type="button"
                className="bt-btn"
                aria-expanded={showGrowth}
                onClick={() => setShowGrowth((v) => !v)}
              >
                Crecimiento y avisos
              </button>
              {showGrowth && (
                <GrowthWorkspace
                  session={retentionSession}
                  {...(retentionSession.branchId ? { branchId: retentionSession.branchId } : {})}
                  locale="es"
                />
              )}
            </section>
          )}
          <section aria-label="Buscar clientes" className="space-y-3">
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void run(() => getList(search));
              }}
              className="flex flex-wrap gap-2"
            >
              <label>
                Nombre, correo o teléfono{' '}
                <input
                  value={search}
                  maxLength={120}
                  onChange={(e) => setSearch(e.target.value)}
                  className="border rounded p-2"
                  type="search"
                />
              </label>
              <button disabled={busy} type="submit" className="border rounded px-3">
                Buscar
              </button>
              <button
                disabled={busy}
                type="button"
                onClick={startNew}
                className="border rounded px-3"
              >
                Nuevo cliente
              </button>
            </form>
            {!items.length && !busy && <p>No hay clientes para esta búsqueda.</p>}
            <ul className="divide-y rounded border">
              {items.map((item) => (
                <li key={item.id} className="p-3">
                  <button
                    type="button"
                    disabled={busy}
                    className="text-left w-full"
                    onClick={() => {
                      writeKey.current = null;
                      void run(() => loadDetail(item.id));
                    }}
                  >
                    <strong>{item.fullName}</strong>
                    <span className="block text-sm">
                      {item.phone ?? 'Sin teléfono'} · {item.email ?? 'Sin correo'}
                    </span>
                    <span className="block text-sm">
                      {item.preferredBarber ?? 'Sin barbero preferido'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {cursor && (
              <button
                disabled={busy}
                type="button"
                className="border rounded p-2"
                onClick={() => void run(() => getList(activeQuery, cursor))}
              >
                Siguiente página
              </button>
            )}
            {activeQuery && (
              <button
                disabled={busy}
                type="button"
                onClick={() => {
                  setSearch('');
                  void run(() => getList(''));
                }}
              >
                Ver todos
              </button>
            )}
          </section>
          {editing && (
            <section aria-label="Editar ficha" className="border rounded p-4 space-y-3">
              <h2 className="text-xl font-semibold">
                {detail ? 'Editar cliente' : 'Nuevo cliente'}
              </h2>
              <form onSubmit={save} className="grid gap-3">
                <label>
                  Nombre completo{' '}
                  <input
                    className="block w-full border rounded p-2"
                    required
                    maxLength={120}
                    value={form.fullName}
                    onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                  />
                </label>
                <label>
                  Correo{' '}
                  <input
                    className="block w-full border rounded p-2"
                    type="email"
                    maxLength={254}
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                  />
                </label>
                <label>
                  Teléfono{' '}
                  <input
                    className="block w-full border rounded p-2"
                    type="tel"
                    maxLength={25}
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  />
                </label>
                <p className="text-sm">
                  Indica al menos un medio de contacto. Cambiar el correo invalida los recordatorios
                  anteriores asociados a esa dirección.
                </p>
                <label>
                  Barbero preferido{' '}
                  <select
                    className="block w-full border rounded p-2"
                    value={form.preferredResourceId}
                    onChange={(e) => setForm({ ...form, preferredResourceId: e.target.value })}
                  >
                    <option value="">Sin preferencia</option>
                    {detail?.preferredResourceId &&
                      !barbers.some((b) => b.id === detail.preferredResourceId) && (
                        <option value={detail.preferredResourceId}>
                          {detail.preferredBarber ?? 'Barbero'} (inactivo)
                        </option>
                      )}
                    {barbers.map((barber) => (
                      <option key={barber.id} value={barber.id}>
                        {barber.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex gap-3">
                  <button
                    type="submit"
                    disabled={busy || (!form.email.trim() && !form.phone.trim())}
                    className="border rounded p-2"
                  >
                    Guardar
                  </button>
                  <button type="button" disabled={busy} onClick={() => setEditing(false)}>
                    Cancelar
                  </button>
                </div>
              </form>
            </section>
          )}
          {detail && !editing && (
            <section className="space-y-4 border rounded p-4" aria-label="Ficha del cliente">
              <h2 className="text-xl font-semibold">{detail.fullName}</h2>
              <dl className="grid gap-1">
                <dt>Correo</dt>
                <dd>{detail.email ?? 'No registrado'}</dd>
                <dt>Teléfono</dt>
                <dd>{detail.phone ?? 'No registrado'}</dd>
                <dt>Barbero preferido</dt>
                <dd>{detail.preferredBarber ?? 'Sin preferencia'}</dd>
              </dl>
              <button
                type="button"
                disabled={busy}
                className="border rounded p-2"
                onClick={() => {
                  writeKey.current = null;
                  setEditing(true);
                }}
              >
                Editar ficha
              </button>
              <h3 className="font-semibold">Historial de citas</h3>
              {detail.appointments.length === 0 ? (
                <p>No hay citas registradas.</p>
              ) : (
                <ul className="divide-y">
                  {detail.appointments.map((item) => (
                    <li className="p-2" key={item.id}>
                      <strong>{format(item.startAt)}</strong> ·{' '}
                      {statuses[item.status] ?? item.status}
                      <p>
                        {item.services ?? 'Servicio'} · {item.barbers ?? 'Sin barbero'}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              {detail.nextHistoryCursor && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      setDetail(
                        await mvpApi<Detail>(
                          'mvp/customers/' + detail.id + '?before=' + detail.nextHistoryCursor,
                        ),
                      );
                    })
                  }
                >
                  Citas anteriores
                </button>
              )}
              <h3 className="font-semibold">Notas del cliente</h3>
              {!detail.notes.length && <p>Sin notas.</p>}
              <ul className="divide-y">
                {detail.notes.map((note) => (
                  <li key={note.id} className="py-2">
                    <p className="whitespace-pre-wrap break-words">{note.body}</p>
                    <small>
                      {format(note.createdAt)} ·{' '}
                      {note.purpose === 'service_preference'
                        ? 'Preferencia de servicio'
                        : 'Operativa'}{' '}
                      · {note.visibility === 'manager_only' ? 'Solo dueño' : 'Personal autorizado'}
                    </small>
                  </li>
                ))}
              </ul>
              <p className="text-sm">
                Últimas 100 notas. No registres información médica ni otros datos sensibles.
              </p>
              <form onSubmit={saveNote} className="grid gap-2">
                <label>
                  Finalidad{' '}
                  <select name="purpose" className="border rounded p-2">
                    <option value="service_preference">Preferencia de servicio</option>
                    <option value="operational">Operativa</option>
                  </select>
                </label>
                <label>
                  Visibilidad{' '}
                  <select name="visibility" className="border rounded p-2">
                    <option value="staff">Dueño y recepción</option>
                    {role === 'owner' && <option value="manager_only">Solo dueño</option>}
                  </select>
                </label>
                <label>
                  Nota{' '}
                  <textarea
                    className="block w-full border rounded p-2"
                    name="body"
                    required
                    maxLength={1000}
                  />
                </label>
                <button type="submit" disabled={busy} className="border rounded p-2">
                  Agregar nota
                </button>
              </form>
            </section>
          )}
        </>
      )}
    </main>
  );
}
