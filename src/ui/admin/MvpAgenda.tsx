'use client';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { mvpApi } from '@/ui/auth/mvp-api';
import { MvpRoleNav } from '@/ui/pwa/MvpRoleNav';
type Appointment = {
  id: string;
  customerName: string;
  startAt: string;
  endAt: string;
  status: string;
  version: number;
  resourceId: string;
  resourceName: string;
  serviceId: string;
  serviceName: string;
};
type Slot = {
  resourceId: string;
  resourceName: string;
  startAt: string;
  endAt: string;
  slotToken: string;
};
type Agenda = {
  branchId: string;
  timeZone: string;
  date: string;
  role: string;
  appointments: Appointment[];
  services: { id: string; name: string }[];
};
const statusLabel: Record<string, string> = {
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
const nextStates: Record<string, string[]> = {
  pending: ['confirmed'],
  confirmed: ['checked_in', 'no_show'],
  checked_in: ['in_service'],
  in_service: ['completed'],
};
function addDays(date: string, days: number) {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function localDate(value: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(value));
  return ['year', 'month', 'day']
    .map((p) => parts.find((x) => x.type === p)?.value ?? '')
    .join('-');
}
export function MvpAgenda({ expectedRole }: { expectedRole: 'owner' | 'receptionist' | 'barber' }) {
  const [agenda, setAgenda] = useState<Agenda | null>(null);
  const [date, setDate] = useState('');
  const [days, setDays] = useState<1 | 7>(1);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [mode, setMode] = useState<'new' | 'move' | null>(null);
  const [editing, setEditing] = useState<Appointment | null>(null);
  const [service, setService] = useState('');
  const [bookingDate, setBookingDate] = useState('');
  const [slots, setSlots] = useState<Slot[]>([]);
  const [selected, setSelected] = useState('');
  const [cancelId, setCancelId] = useState('');
  const key = useRef<{ payload: string; id: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    const q = new URLSearchParams({ days: String(days) });
    if (date) q.set('date', date);
    mvpApi<Agenda>('mvp/agenda?' + q, { signal: controller.signal })
      .then((data) => {
        if (data.role !== expectedRole) throw new Error('No tienes permiso para esta agenda.');
        if (!controller.signal.aborted) setAgenda(data);
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) {
          setAgenda(null);
          setError(e.message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [date, days, expectedRole]);
  const current = agenda?.date ?? date;
  const fmt = (value: string) =>
    new Intl.DateTimeFormat('es-MX', {
      timeZone: agenda?.timeZone ?? 'UTC',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(value));
  async function reload() {
    const q = new URLSearchParams({ days: String(days) });
    if (current) q.set('date', current);
    const data = await mvpApi<Agenda>('mvp/agenda?' + q);
    if (data.role !== expectedRole) throw new Error('Sin permiso.');
    setAgenda(data);
  }
  function startNew(appointment?: Appointment) {
    setMode(appointment ? 'move' : 'new');
    setEditing(appointment ?? null);
    setService(appointment?.serviceId ?? '');
    setBookingDate(
      appointment && agenda ? localDate(appointment.startAt, agenda.timeZone) : current,
    );
    setSlots([]);
    setSelected('');
    key.current = null;
    setError('');
  }
  async function findSlots(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!agenda) return;
    setBusy(true);
    setError('');
    setSlots([]);
    setSelected('');
    try {
      const q = new URLSearchParams({
        branchId: agenda.branchId,
        serviceId: service,
        date: bookingDate,
      });
      const data = await mvpApi<Slot[]>('availability?' + q);
      setSlots(data);
      if (!data.length) setNotice('No hay horarios disponibles.');
      else setNotice('Selecciona un horario.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo consultar.');
    } finally {
      setBusy(false);
    }
  }
  async function mutate(path: string, payload: unknown, idempotencyKey?: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await mvpApi(path, {
        method: 'POST',
        body: JSON.stringify(payload),
        ...(idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {}),
      });
      await reload();
      setNotice('Cita actualizada.');
      setMode(null);
      setEditing(null);
      setCancelId('');
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No fue posible guardar.');
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function submitBooking(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!agenda) return;
    const slot = slots.find((s) => s.slotToken === selected);
    if (!slot) return;
    if (mode === 'move' && editing) {
      const end = new Date(
        Date.parse(slot.startAt) + (Date.parse(editing.endAt) - Date.parse(editing.startAt)),
      ).toISOString();
      await mutate('appointments/' + editing.id + '/reschedule', {
        startAt: slot.startAt,
        endAt: end,
        resourceId: slot.resourceId,
        expectedVersion: editing.version,
      });
      return;
    }
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email') ?? '').trim();
    const phone = String(form.get('phone') ?? '').trim();
    const payload = {
      branchId: agenda.branchId,
      resourceId: slot.resourceId,
      serviceId: service,
      customerName: form.get('name'),
      source: 'staff',
      startAt: slot.startAt,
      endAt: slot.endAt,
      slotToken: slot.slotToken,
      ...(email ? { customerEmail: email } : {}),
      ...(phone ? { customerPhone: phone } : {}),
      notifyEmail: Boolean(email) && form.get('notify') === 'on',
    };
    const encoded = JSON.stringify(payload);
    if (!key.current || key.current.payload !== encoded)
      key.current = { payload: encoded, id: crypto.randomUUID() };
    await mutate('appointments', payload, key.current.id);
  }
  return (
    <main id="main-content" className="bt-shell bt-stack bt-mvp">
      {agenda ? (
        <MvpRoleNav role={expectedRole} />
      ) : (
        <Link href="/login" prefetch={false}>
          Iniciar sesión
        </Link>
      )}
      <h1>{expectedRole === 'barber' ? 'Mi agenda' : 'Agenda de la barbería'}</h1>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {loading && <p role="status">Cargando agenda…</p>}
      {agenda && (
        <>
          <div className="bt-row">
            <label>
              Fecha{' '}
              <input
                type="date"
                value={current}
                disabled={busy || loading}
                onChange={(e) => {
                  if (e.target.value) setDate(e.target.value);
                }}
              />
            </label>
            <button
              type="button"
              disabled={busy || loading}
              onClick={() => setDate(addDays(current, -days))}
            >
              Anterior
            </button>
            <button
              type="button"
              disabled={busy || loading}
              onClick={() => setDate(addDays(current, days))}
            >
              Siguiente
            </button>
            <label>
              Vista{' '}
              <select
                value={days}
                disabled={busy || loading}
                onChange={(e) => setDays(e.target.value === '7' ? 7 : 1)}
              >
                <option value={1}>Día</option>
                <option value={7}>Semana</option>
              </select>
            </label>
            {expectedRole !== 'barber' && (
              <button type="button" disabled={busy || loading} onClick={() => startNew()}>
                Nueva cita
              </button>
            )}
          </div>
          <p>Zona horaria: {agenda.timeZone}</p>
          {!loading &&
            Array.from({ length: days }, (_, index) => addDays(current, index)).map((day) => (
              <section className="bt-card bt-stack" key={day}>
                <h2>{day}</h2>
                {agenda.appointments.filter((a) => localDate(a.startAt, agenda.timeZone) === day)
                  .length === 0 ? (
                  <p>Sin citas.</p>
                ) : (
                  <ul>
                    {agenda.appointments
                      .filter((a) => localDate(a.startAt, agenda.timeZone) === day)
                      .map((a) => (
                        <li key={a.id}>
                          <strong>
                            {fmt(a.startAt)} – {fmt(a.endAt)} · {a.customerName}
                          </strong>
                          <p>
                            {a.serviceName} · {a.resourceName} · {statusLabel[a.status] ?? a.status}
                          </p>
                          {expectedRole !== 'barber' && (
                            <div className="bt-row">
                              {(nextStates[a.status] ?? []).map((status) => (
                                <button
                                  type="button"
                                  key={status}
                                  disabled={busy}
                                  onClick={() =>
                                    void mutate('appointments/' + a.id + '/status', {
                                      status,
                                      expectedVersion: a.version,
                                    })
                                  }
                                >
                                  {statusLabel[status]}
                                </button>
                              ))}
                              {a.status === 'completed' && (
                                <Link href={'/caja?appointmentId=' + a.id}>
                                  Consultar / cobrar cita
                                </Link>
                              )}
                              {a.status === 'confirmed' && (
                                <button type="button" disabled={busy} onClick={() => startNew(a)}>
                                  Reprogramar
                                </button>
                              )}
                              {['pending', 'confirmed', 'checked_in'].includes(a.status) && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setCancelId(a.id)}
                                >
                                  Cancelar cita
                                </button>
                              )}
                            </div>
                          )}
                          {cancelId === a.id && (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                const data = new FormData(e.currentTarget);
                                void mutate('appointments/' + a.id + '/cancel', {
                                  reason: data.get('reason'),
                                  expectedVersion: a.version,
                                });
                              }}
                            >
                              <label>
                                Motivo{' '}
                                <input name="reason" required minLength={2} maxLength={240} />
                              </label>
                              <button type="submit" disabled={busy}>
                                Confirmar cancelación
                              </button>
                              <button type="button" onClick={() => setCancelId('')}>
                                Volver
                              </button>
                            </form>
                          )}
                        </li>
                      ))}
                  </ul>
                )}
              </section>
            ))}
          {mode && expectedRole !== 'barber' && (
            <section className="bt-card bt-stack">
              <h2>{mode === 'move' ? 'Reprogramar cita' : 'Nueva cita'}</h2>
              <form onSubmit={(e) => void findSlots(e)}>
                <fieldset disabled={busy}>
                  <label>
                    Servicio{' '}
                    <select
                      required
                      disabled={mode === 'move'}
                      value={service}
                      onChange={(e) => {
                        setService(e.target.value);
                        setSlots([]);
                        setSelected('');
                      }}
                    >
                      <option value="">Seleccionar</option>
                      {agenda.services.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Fecha{' '}
                    <input
                      type="date"
                      value={bookingDate}
                      required
                      onChange={(e) => {
                        setBookingDate(e.target.value);
                        setSlots([]);
                        setSelected('');
                      }}
                    />
                  </label>
                  <button type="submit">Buscar horarios</button>
                </fieldset>
              </form>
              {slots.length > 0 && (
                <form onSubmit={(e) => void submitBooking(e)}>
                  <fieldset disabled={busy}>
                    <legend>Horario y barbero</legend>
                    {slots.map((slot) => (
                      <label key={slot.slotToken}>
                        <input
                          type="radio"
                          name="slot"
                          checked={selected === slot.slotToken}
                          onChange={() => setSelected(slot.slotToken)}
                        />
                        {fmt(slot.startAt)} · {slot.resourceName}
                      </label>
                    ))}
                    {mode === 'new' && (
                      <>
                        <label>
                          Nombre del cliente{' '}
                          <input name="name" required minLength={2} maxLength={120} />
                        </label>
                        <label>
                          Teléfono <input type="tel" name="phone" />
                        </label>
                        <label>
                          Correo <input type="email" name="email" />
                        </label>
                        <label>
                          <input type="checkbox" name="notify" /> Enviar correo solicitado por el
                          cliente
                        </label>
                      </>
                    )}
                    <button type="submit" disabled={!selected || busy}>
                      Guardar cita
                    </button>
                  </fieldset>
                </form>
              )}
              <button type="button" disabled={busy} onClick={() => setMode(null)}>
                Cerrar formulario
              </button>
            </section>
          )}
        </>
      )}
    </main>
  );
}
