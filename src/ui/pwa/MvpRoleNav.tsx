'use client';

import Link from 'next/link';
import { useState } from 'react';
import { mvpApi } from '@/ui/auth/mvp-api';
import { clearActiveSession } from '@/ui/auth/session-store';

type Role = 'owner' | 'barber' | 'receptionist';
const links: Record<Role, readonly (readonly [string, string])[]> = {
  owner: [
    ['/admin', 'Agenda'],
    ['/clientes', 'Clientes'],
    ['/caja', 'Caja'],
    ['/comisiones', 'Comisiones'],
    ['/reportes', 'Reportes'],
    ['/admin/equipo', 'Equipo'],
    ['/admin/configuracion', 'Configuración'],
  ],
  barber: [
    ['/barber', 'Mi agenda'],
    ['/comisiones', 'Mis comisiones'],
  ],
  receptionist: [
    ['/reception', 'Agenda'],
    ['/clientes', 'Clientes'],
    ['/caja', 'Caja'],
  ],
};

export function MvpRoleNav({
  role,
  agendaOnly = false,
}: {
  readonly role: Role;
  readonly agendaOnly?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function logout() {
    setBusy(true);
    setError('');
    try {
      await mvpApi('iam/logout', { method: 'POST' });
      clearActiveSession();
      window.location.replace('/login');
    } catch {
      setError('No se pudo finalizar la sesión. Verifica la conexión e inténtalo de nuevo.');
      setBusy(false);
    }
  }

  return (
    <nav aria-label="Estación de trabajo" className="bt-mvp-nav">
      <div className="bt-row">
        {links[role].slice(0, agendaOnly ? 1 : undefined).map(([href, label], index) => (
          <Link
            key={href}
            href={href}
            prefetch={false}
            className="bt-btn"
            aria-current={index === 0 ? 'page' : undefined}
          >
            {label}
          </Link>
        ))}
        <button type="button" className="bt-btn" onClick={() => void logout()} disabled={busy}>
          {busy ? 'Cerrando sesión…' : 'Cerrar sesión'}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </nav>
  );
}
