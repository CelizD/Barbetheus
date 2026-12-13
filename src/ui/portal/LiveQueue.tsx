'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { LiveQueueView } from '@/modules/booking/application/live-queue';
import { callBarbetheusApi } from '@/ui/admin/api-client';
import { loadActiveSession } from '@/ui/auth/session-store';

export function LiveQueue({ slug, branchId }: { slug: string; branchId?: string }) {
  const [queue, setQueue] = useState<LiveQueueView | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const session = loadActiveSession();
    const selectedBranch = branchId || session?.branchId;
    if (!session || !selectedBranch) {
      setError('Inicia sesión en el panel y selecciona una sucursal antes de abrir el turnero.');
      return;
    }
    let active = true;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      const result = await callBarbetheusApi<LiveQueueView>({
        path: '/owner/queue?' + new URLSearchParams({ slug, branchId: selectedBranch! }),
        method: 'GET',
        session: session!,
        locale: 'es',
      });
      if (!active) return;
      if (result.ok && result.data) {
        setQueue(result.data);
        setError('');
      } else {
        setQueue(null);
        setError(
          result.status === 401 || result.status === 403
            ? 'No hay una sesión autorizada para esta sucursal.'
            : 'No se pudo actualizar el turnero. Reintentando…',
        );
      }
      timeout = setTimeout(() => void refresh(), 10_000);
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [slug, branchId]);
  return (
    <main id="main-content" className="bt-shell bt-stack bt-mvp">
      <header className="bt-card bt-stack">
        <h1>Pantalla de turnos</h1>
        {queue && (
          <>
            <h2>{queue.branchName}</h2>
            <p>Actualizado: {new Date(queue.updatedAt).toLocaleTimeString('es-MX')}</p>
          </>
        )}
        <p>Consulta los últimos ocho caracteres de tu folio.</p>
      </header>
      {error ? (
        <section className="bt-card bt-stack">
          <p role="alert">{error}</p>
          <Link href="/login">Iniciar sesión</Link>
        </section>
      ) : !queue ? (
        <p role="status">Consultando turnos…</p>
      ) : (
        <div className="bt-live-grid">
          {(['in_service', 'checked_in'] as const).map((status) => (
            <section key={status} className="bt-card bt-stack">
              <h2>{status === 'in_service' ? 'En atención' : 'En espera'}</h2>
              {queue.turns.filter((turn) => turn.status === status).length === 0 && (
                <p>No hay turnos.</p>
              )}
              {queue.turns
                .filter((turn) => turn.status === status)
                .map((turn, index) => (
                  <p key={turn.folio + ':' + index} className="bt-queue-folio">
                    {turn.folio}
                  </p>
                ))}
            </section>
          ))}
        </div>
      )}
    </main>
  );
}
