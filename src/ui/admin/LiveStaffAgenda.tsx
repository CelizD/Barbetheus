'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { mvpApi } from '@/ui/auth/mvp-api';
import { MvpRoleNav } from '@/ui/pwa/MvpRoleNav';

type Appointment = {
  id: string;
  customerName: string;
  status: string;
  startAt: string;
  endAt: string;
};
export function LiveStaffAgenda({ role }: { role: 'barber' | 'receptionist' }) {
  const [appointments, setAppointments] = useState<Appointment[] | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setAppointments(null);
    void (async () => {
      try {
        const me = await mvpApi<{ role: string; branchId: string | null }>('iam/me', {
          signal: controller.signal,
        });
        if (me.role !== role || !me.branchId)
          throw new Error('No tienes permiso para esta agenda.');
        const result = await mvpApi<{ appointments: Appointment[] }>(
          'appointments?' + new URLSearchParams({ branchId: me.branchId, upcoming: 'true' }),
          { signal: controller.signal },
        );
        if (!controller.signal.aborted) setAppointments(result.appointments);
      } catch (e) {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : 'No se pudo cargar la agenda.');
      }
    })();
    return () => controller.abort();
  }, [role, revision]);
  return (
    <main id="main-content" className="bt-shell bt-stack bt-mvp">
      <MvpRoleNav role={role} agendaOnly />
      <header className="bt-owner-page-heading">
        <div>
          <h1>{role === 'barber' ? 'Mi agenda' : 'Agenda de recepción'}</h1>
          <p>Próximas citas registradas (hora UTC).</p>
        </div>
        <button type="button" className="bt-btn" onClick={() => setRevision((v) => v + 1)}>
          Actualizar
        </button>
      </header>
      {error ? (
        <div className="bt-alert" role="alert">
          {error} <Link href="/login">Iniciar sesión</Link>
        </div>
      ) : appointments === null ? (
        <p role="status">Cargando agenda…</p>
      ) : appointments.length === 0 ? (
        <p className="bt-card">No hay citas próximas.</p>
      ) : (
        <div className="bt-live-grid">
          {appointments.map((a) => (
            <article key={a.id} className="bt-card bt-stack">
              <h2>{a.customerName}</h2>
              <p>
                {new Date(a.startAt).toLocaleString('es-MX', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                  timeZone: 'UTC',
                })}
              </p>
              <p>{a.status}</p>
            </article>
          ))}
        </div>
      )}
    </main>
  );
}
