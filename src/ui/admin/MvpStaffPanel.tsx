'use client';

import { useCallback, useEffect, useState } from 'react';
import { mvpApi } from '@/ui/auth/mvp-api';

type Staff = {
  userId: string;
  displayName: string;
  email: string;
  roleCode: string;
  active: boolean;
};
type Location = { id: string; name: string };

export function MvpStaffPanel() {
  const [staff, setStaff] = useState<Staff[]>([]);
  const [location, setLocation] = useState<Location | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const refresh = useCallback(async () => {
    const me = await mvpApi<{ role: string }>('iam/me');
    if (me.role !== 'owner') throw new Error('Solo el dueño puede gestionar empleados.');
    const branches = await mvpApi<Location[]>('branches');
    if (branches.length !== 1 || !branches[0])
      throw new Error('Se requiere una única ubicación activa.');
    const data = await mvpApi<{ staff: Staff[] }>('staff');
    setLocation(branches[0]);
    setStaff(data.staff);
  }, []);
  useEffect(() => {
    refresh()
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  }, [refresh]);

  async function mutate(init: RequestInit) {
    setBusy(true);
    setError('');
    try {
      await mvpApi('staff', init);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No fue posible guardar.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="main-content" className="bt-mvp bt-shell">
      <h1>Equipo de trabajo</h1>
      <p>
        Gestiona barberos y recepción de {location?.name ?? 'tu barbería'}. Las operaciones
        requieren una sesión del dueño con MFA y reautenticación reciente.
      </p>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Procesando…</p>}
      {location && (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const data = new FormData(form);
              const payload = {
                branchId: location.id,
                displayName: data.get('name'),
                email: data.get('email'),
                password: data.get('password'),
                roleCode: data.get('role'),
              };
              form.reset();
              void mutate({ method: 'POST', body: JSON.stringify(payload) });
            }}
          >
            <fieldset disabled={busy}>
              <legend>Nuevo empleado</legend>
              <label>
                Nombre <input name="name" required minLength={2} maxLength={120} />
              </label>
              <label>
                Correo <input name="email" required type="email" />
              </label>
              <label>
                Contraseña{' '}
                <input
                  name="password"
                  type="password"
                  required
                  minLength={12}
                  autoComplete="new-password"
                />
              </label>
              <label>
                Rol{' '}
                <select name="role">
                  <option value="barber">Barbero</option>
                  <option value="receptionist">Recepción</option>
                </select>
              </label>
              <button type="submit">Crear empleado</button>
            </fieldset>
          </form>
          <h2>Empleados registrados</h2>
          <ul>
            {staff.map((member) => (
              <li key={member.userId}>
                <strong>{member.displayName}</strong> · {member.email} ·{' '}
                {member.roleCode === 'owner'
                  ? 'Dueño'
                  : member.roleCode === 'barber'
                    ? 'Barbero'
                    : member.roleCode === 'receptionist'
                      ? 'Recepción'
                      : member.roleCode}{' '}
                · {member.active ? 'Activo' : 'Inactivo'}
                {['barber', 'receptionist'].includes(member.roleCode) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void mutate({
                        method: 'PATCH',
                        body: JSON.stringify({ userId: member.userId, active: !member.active }),
                      })
                    }
                  >
                    {member.active ? 'Desactivar' : 'Activar'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
