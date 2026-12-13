'use client';
import { useEffect, useState } from 'react';
import type { BookingSetup } from '@/modules/booking/application/legacy-booking-setup';
import { callBarbetheusApi, type AdminSessionCredentials } from './api-client';

type Hour = Pick<BookingSetup['hours'][number], 'dayOfWeek' | 'startTime' | 'endTime'>;
export function BookingSetupPanel({
  session,
  branchId,
  locale,
  fetchImpl,
}: {
  session: AdminSessionCredentials;
  branchId: string;
  locale: 'es' | 'en';
  fetchImpl?: typeof fetch;
}) {
  const es = locale === 'es';
  const [setup, setSetup] = useState<BookingSetup | null>(null);
  const [scope, setScope] = useState('');
  const [hours, setHours] = useState<Hour[]>([]);
  const [serviceId, setServiceId] = useState('');
  const [skills, setSkills] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const path = '/branches/' + encodeURIComponent(branchId) + '/booking-setup';
  useEffect(() => {
    let active = true;
    setSetup(null);
    void callBarbetheusApi<BookingSetup>({
      path,
      method: 'GET',
      session,
      locale,
      ...(fetchImpl ? { fetchImpl } : {}),
    }).then((res) => {
      if (!active) return;
      if (res.ok && res.data) {
        setSetup(res.data);
        setScope('');
        setHours(
          res.data.hours
            .filter((h) => h.resourceId === null)
            .map(({ dayOfWeek, startTime, endTime }) => ({ dayOfWeek, startTime, endTime })),
        );
        setServiceId('');
        setSkills([]);
      } else
        setMessage({
          error: true,
          text: es
            ? 'No se pudo consultar la configuración de horarios.'
            : 'Could not load booking setup.',
        });
    });
    return () => {
      active = false;
    };
  }, [path, session, locale, es, fetchImpl, retry]);

  async function save(body: unknown) {
    setBusy(true);
    setMessage(null);
    const response = await callBarbetheusApi({
      path,
      method: 'PUT',
      session,
      locale,
      body,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    setBusy(false);
    if (response.ok) {
      setMessage({ error: false, text: es ? 'Configuración guardada.' : 'Configuration saved.' });
      setRetry((v) => v + 1);
    } else
      setMessage({
        error: true,
        text: es
          ? 'No se guardaron los cambios. Comprueba los horarios, el personal y tus permisos.'
          : 'Changes were not saved. Check hours, staff and permissions.',
      });
  }
  const days = es
    ? ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']
    : ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return (
    <article className="bt-card bt-owner-profile bt-stack">
      <h2>{es ? 'Disponibilidad y servicios' : 'Availability & services'}</h2>
      <p>
        {es
          ? 'Define los horarios y quién puede realizar cada servicio. Solo los horarios guardados aparecen en el portal.'
          : 'Define working hours and who can perform each service. Only saved hours appear in the portal.'}
      </p>
      {message && (
        <p role={message.error ? 'alert' : 'status'} className="bt-owner-notice">
          {message.text}
        </p>
      )}
      {!setup ? (
        message?.error ? (
          <button
            type="button"
            className="bt-btn"
            onClick={() => {
              setMessage(null);
              setRetry((v) => v + 1);
            }}
          >
            {es ? 'Reintentar' : 'Retry'}
          </button>
        ) : (
          <p role="status">{es ? 'Cargando disponibilidad…' : 'Loading availability…'}</p>
        )
      ) : (
        <>
          <h3>{setup.branchName}</h3>
          <label className="bt-field">
            <span className="bt-label">{es ? 'Horario de' : 'Hours for'}</span>
            <select
              className="bt-input"
              value={scope}
              disabled={busy}
              onChange={(e) => {
                const id = e.target.value;
                setScope(id);
                setHours(
                  setup.hours
                    .filter((h) => h.resourceId === (id || null))
                    .map(({ dayOfWeek, startTime, endTime }) => ({
                      dayOfWeek,
                      startTime,
                      endTime,
                    })),
                );
              }}
            >
              <option value="">{es ? 'Sucursal' : 'Branch'}</option>
              {setup.barbers.map((b) => (
                <option value={b.id} key={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          {hours.length === 0 && <p>{es ? 'Sin horario configurado.' : 'No hours configured.'}</p>}
          <form
            className="bt-stack"
            onSubmit={(e) => {
              e.preventDefault();
              void save({ action: 'hours', resourceId: scope || null, hours });
            }}
          >
            {hours.map((hour, i) => (
              <div className="bt-row" key={i}>
                <select
                  className="bt-input"
                  aria-label={es ? 'Día' : 'Day'}
                  value={hour.dayOfWeek}
                  disabled={busy}
                  onChange={(e) =>
                    setHours((rows) =>
                      rows.map((h, j) =>
                        j === i ? { ...h, dayOfWeek: Number(e.target.value) } : h,
                      ),
                    )
                  }
                >
                  {days.map((day, index) => (
                    <option value={index} key={day}>
                      {day}
                    </option>
                  ))}
                </select>
                <input
                  className="bt-input"
                  type="time"
                  required
                  aria-label={es ? 'Inicio' : 'Start'}
                  value={hour.startTime}
                  disabled={busy}
                  onChange={(e) =>
                    setHours((rows) =>
                      rows.map((h, j) => (j === i ? { ...h, startTime: e.target.value } : h)),
                    )
                  }
                />
                <input
                  className="bt-input"
                  type="time"
                  required
                  aria-label={es ? 'Fin' : 'End'}
                  value={hour.endTime}
                  disabled={busy}
                  onChange={(e) =>
                    setHours((rows) =>
                      rows.map((h, j) => (j === i ? { ...h, endTime: e.target.value } : h)),
                    )
                  }
                />
                <button
                  className="bt-btn"
                  type="button"
                  disabled={busy}
                  onClick={() => setHours((rows) => rows.filter((_, j) => j !== i))}
                >
                  {es ? 'Quitar' : 'Remove'}
                </button>
              </div>
            ))}
            <div className="bt-row">
              <button
                className="bt-btn"
                type="button"
                disabled={busy}
                onClick={() =>
                  setHours((rows) => [
                    ...rows,
                    { dayOfWeek: 1, startTime: '09:00', endTime: '18:00' },
                  ])
                }
              >
                {es ? 'Añadir horario' : 'Add hours'}
              </button>
              <button type="submit" className="bt-btn bt-btn-primary" disabled={busy}>
                {es ? 'Guardar horarios' : 'Save hours'}
              </button>
            </div>
          </form>
          <h3>{es ? 'Asignar barberos a servicios' : 'Assign barbers to services'}</h3>
          {!setup.barbers.length && (
            <p>
              {es
                ? 'Crea al menos un barbero activo en Servicios y equipo.'
                : 'Create an active barber in Services & team.'}
            </p>
          )}
          <label className="bt-field">
            <span className="bt-label">{es ? 'Servicio publicado' : 'Published service'}</span>
            <select
              className="bt-input"
              disabled={busy}
              value={serviceId}
              onChange={(e) => {
                setServiceId(e.target.value);
                setSkills(
                  setup.services
                    .find((s) => s.id === e.target.value)
                    ?.resourceIds.filter((id) => setup.barbers.some((b) => b.id === id)) || [],
                );
              }}
            >
              <option value="">{es ? 'Selecciona un servicio' : 'Select a service'}</option>
              {setup.services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          {serviceId && (
            <form
              className="bt-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void save({ action: 'skills', serviceId, resourceIds: skills });
              }}
            >
              {setup.barbers.map((b) => (
                <label key={b.id}>
                  <input
                    type="checkbox"
                    checked={skills.includes(b.id)}
                    disabled={busy}
                    onChange={(e) =>
                      setSkills((v) =>
                        e.target.checked ? [...v, b.id] : v.filter((id) => id !== b.id),
                      )
                    }
                  />{' '}
                  {b.name}
                </label>
              ))}
              <button className="bt-btn bt-btn-primary" type="submit" disabled={busy}>
                {es ? 'Guardar asignaciones' : 'Save assignments'}
              </button>
            </form>
          )}
        </>
      )}
    </article>
  );
}
