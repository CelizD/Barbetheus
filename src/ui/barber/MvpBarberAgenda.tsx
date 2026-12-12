'use client';

import { useCallback, useEffect, useState } from 'react';
import { mvpApi } from '@/ui/auth/mvp-api';

type Appointment = {
  id: string;
  startAt: string;
  endAt: string;
  customerName: string;
  status: string;
};
export function MvpBarberAgenda() {
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    setAppointments([]);
    try {
      const me = await mvpApi<{ role: string }>('iam/me');
      if (me.role !== 'barber') throw new Error('Esta agenda es exclusiva del barbero.');
      const data = await mvpApi<{ appointments: Appointment[] }>('appointments');
      setAppointments(data.appointments);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No fue posible consultar la agenda.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return (
    <main className="bt-shell">
      <h1>Mi agenda</h1>
      <p>Consulta únicamente las citas que te fueron asignadas.</p>
      <button onClick={() => void refresh()} disabled={loading}>
        Actualizar agenda
      </button>
      {error && <p role="alert">{error}</p>}
      {loading ? (
        <p role="status">Cargando…</p>
      ) : !error && appointments.length === 0 ? (
        <p>No tienes citas asignadas.</p>
      ) : (
        <ul>
          {appointments.map((appointment) => (
            <li key={appointment.id}>
              <strong>{appointment.customerName}</strong> ·{' '}
              {new Date(appointment.startAt).toLocaleString('es-MX')} –{' '}
              {new Date(appointment.endAt).toLocaleTimeString('es-MX')} · {appointment.status}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
