import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MvpPlatformConsole } from './MvpPlatformConsole';
import { saveActiveSession, loadActiveSession } from '@/ui/auth/session-store';

const active = {
  tenantId: 't1',
  name: 'Prueba Uno',
  slug: 'uno',
  status: 'active',
  subscriptionStatus: 'active',
  manualValidUntil: '2099-01-01T00:00:00Z',
};
const expired = {
  ...active,
  tenantId: 't2',
  name: 'Prueba Dos',
  manualValidUntil: '2000-01-01T00:00:00Z',
};
const suspended = { ...active, tenantId: 't3', name: 'Prueba Tres', status: 'suspended' };
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const listing = { data: { items: [active, expired, suspended], nextOffset: 50 } };
function button(name: string) {
  return screen.getByRole('button', { name });
}
function click(name: string) {
  fireEvent.click(button(name));
}
function submit(name: string) {
  fireEvent.submit(button(name).closest('form')!);
}
function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
let fetcher: ReturnType<typeof vi.fn>;
beforeEach(() => {
  window.sessionStorage.clear();
  fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});
function operator() {
  saveActiveSession({ tenantId: 'context', roleCode: 'volantius_support' });
}
function requests() {
  return fetcher.mock.calls.map(([path, init]) => ({
    path,
    method: init?.method,
    body: init?.body ? JSON.parse(init.body) : null,
  }));
}

describe('MVP-10 platform console', () => {
  it('shows no data or controls for missing, owner or pasted-token sessions', async () => {
    const view = render(<MvpPlatformConsole />);
    await screen.findByRole('alert');
    expect(fetcher).not.toHaveBeenCalled();
    expect(screen.queryByText('Barberías contratadas')).toBeNull();
    saveActiveSession({ tenantId: 'owner', roleCode: 'owner' });
    click('Verificar acceso');
    await screen.findByRole('alert');
    expect(fetcher).not.toHaveBeenCalled();
    saveActiveSession({
      tenantId: 'operator',
      roleCode: 'volantius_support',
      bearerToken: 'not-a-cookie',
    });
    click('Verificar acceso');
    await screen.findByRole('alert');
    expect(fetcher).not.toHaveBeenCalled();
    view.unmount();
  });
  it('does not display mock records for MFA denial and verifies access again', async () => {
    operator();
    fetcher
      .mockResolvedValueOnce(response({ error: { code: 'MFA_REQUIRED' } }, 403))
      .mockResolvedValueOnce(response({ data: { items: [], nextOffset: null } }));
    render(<MvpPlatformConsole />);
    await screen.findByText(/MFA_REQUIRED/);
    expect(screen.queryByText('Barberías contratadas')).toBeNull();
    click('Verificar acceso');
    await screen.findByText('No hay barberías contratadas en esta página.');
    expect(fetcher.mock.calls[0]?.[1].headers.get('X-Tenant-Id')).toBe('context');
    expect(fetcher.mock.calls[0]?.[1].headers.has('Authorization')).toBe(false);
    expect(fetcher.mock.calls[0]?.[1].cache).toBe('no-store');
  });
  it('lists real states, paginates, reads audit and closes the detail', async () => {
    operator();
    fetcher
      .mockResolvedValueOnce(response(listing))
      .mockResolvedValueOnce(response({ data: { items: [], nextOffset: null } }))
      .mockResolvedValueOnce(response(listing))
      .mockResolvedValueOnce(
        response({
          data: {
            items: [
              {
                id: 'e1',
                actorUserId: 'operator',
                action: 'iam.tenant.private_created',
                outcome: 'success',
                occurredAt: '2026-01-01T00:00:00Z',
                requestId: 'req',
              },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(response({ data: { items: [] } }));
    render(<MvpPlatformConsole />);
    await screen.findByText('Prueba Uno');
    expect(screen.getByText(/uno · Activo/)).toBeTruthy();
    expect(screen.getByText(/uno · Vencido/)).toBeTruthy();
    expect(screen.getByText(/uno · Suspendido/)).toBeTruthy();
    click('Siguiente');
    await screen.findByText('No hay barberías contratadas en esta página.');
    click('Anterior');
    await screen.findByText('Prueba Uno');
    click('Auditoría de Prueba Uno');
    await screen.findByText('Alta privada · success');
    click('Cerrar auditoría');
    expect(screen.queryByText('Alta privada · success')).toBeNull();
    click('Auditoría de Prueba Dos');
    await screen.findByText('No hay operaciones registradas.');
    expect(requests().some((r) => r.path.includes('offset=50'))).toBe(true);
  });
  it('creates and delivers through the API, with explicit email failure and validation', async () => {
    operator();
    fetcher
      .mockResolvedValueOnce(response(listing))
      .mockResolvedValueOnce(response({ data: { delivery: 'failed' } }, 201))
      .mockResolvedValueOnce(response(listing));
    render(<MvpPlatformConsole />);
    await screen.findByText('Prueba Uno');
    fill('Nombre de la barbería', 'Nueva');
    fill('Enlace (slug)', 'nueva');
    fill('Nombre del dueño', 'Dueño');
    fill('Correo del dueño', 'owner@example.test');
    fill('Vigencia (hora local del operador)', '2000-01-01T00:00');
    submit('Crear y enviar invitación');
    await screen.findByText(/Selecciona una vigencia futura/);
    fill('Vigencia (hora local del operador)', '2099-01-01T00:00');
    submit('Crear y enviar invitación');
    await screen.findByText(/correo no se entregó/);
    expect(requests().find((r) => r.body?.action === 'create')?.body).toMatchObject({
      ownerEmail: 'owner@example.test',
      branchCode: 'principal',
      slug: 'nueva',
      maxStaff: 5,
    });
  });
  it('reauthenticates, reissues the link, suspends and renews the selected tenant', async () => {
    operator();
    fetcher
      .mockResolvedValueOnce(response(listing))
      .mockResolvedValueOnce(response({ data: { mfaVerified: true } }))
      .mockResolvedValueOnce(response({ data: { delivery: 'sent' } }))
      .mockResolvedValueOnce(response(listing))
      .mockResolvedValueOnce(response({ data: { status: 'suspended' } }))
      .mockResolvedValueOnce(response(listing))
      .mockResolvedValueOnce(response({ data: { status: 'active' } }))
      .mockResolvedValueOnce(response(listing));
    render(<MvpPlatformConsole />);
    await screen.findByText('Prueba Uno');
    fill('Contraseña', 'synthetic-test');
    fill('Código de autenticador', '123456');
    submit('Reautenticar');
    await screen.findByText(/Identidad verificada/);
    click('Administrar Prueba Uno');
    click('Reenviar enlace de acceso del dueño');
    await screen.findByText('Enlace enviado al propietario.');
    await screen.findByText('Prueba Uno');
    click('Administrar Prueba Uno');
    submit('Suspender');
    await screen.findByText('Operación registrada.');
    await screen.findByText('Prueba Tres');
    click('Administrar Prueba Tres');
    expect(button('Suspender')).toBeDisabled();
    expect(button('Reenviar enlace de acceso del dueño')).toBeDisabled();
    fill('Nueva vigencia', '2099-02-01T00:00');
    submit('Renovar o reactivar');
    await screen.findByText('Operación registrada.');
    await screen.findByText('Prueba Tres');
    click('Administrar Prueba Dos');
    click('Cerrar administración');
    expect(screen.queryByRole('region', { name: 'Administrar barbería' })).toBeNull();
    expect(
      requests()
        .filter((r) => r.body?.action)
        .map((r) => [r.body.action, r.body.tenantId]),
    ).toEqual([
      ['invite', 't1'],
      ['set_access', 't1'],
      ['activate', 't3'],
    ]);
    expect(loadActiveSession()?.tenantId).toBe('context');
  });
  it('hides loaded data if authorization is revoked and reports network errors', async () => {
    operator();
    fetcher
      .mockResolvedValueOnce(response(listing))
      .mockResolvedValueOnce(response({ error: { code: 'FORBIDDEN' } }, 403))
      .mockRejectedValueOnce(new Error('offline'));
    render(<MvpPlatformConsole />);
    await screen.findByText('Prueba Uno');
    click('Auditoría de Prueba Uno');
    await screen.findByText(/FORBIDDEN/);
    expect(screen.queryByText('Prueba Uno')).toBeNull();
    click('Verificar acceso');
    await screen.findByText(/offline/);
    await waitFor(() => expect(button('Verificar acceso')).not.toBeDisabled());
  });
});
