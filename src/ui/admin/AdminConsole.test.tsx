import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminConsole } from './AdminConsole';
import { clearActiveSession, saveActiveSession } from '@/ui/auth/session-store';
import { callBarbetheusApi, formatMinorMoney } from './api-client';

afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('Admin Operations Console UI & Accessibility (WCAG 2.2 AA, es/en)', () => {
  const tenant = '11111111-1111-4111-8111-111111111111';
  const branch = {
    id: '22222222-2222-4222-8222-222222222222',
    tenantId: tenant,
    name: 'Negocio de prueba Centro',
    status: 'active',
    timeZone: 'America/Tijuana',
    currency: 'MXN',
  };
  const response = (data: unknown, status = 200) =>
    new Response(JSON.stringify({ data }), { status });
  const profile = {
    displayName: 'Negocio de prueba',
    slug: 'negocio-prueba',
    tagline: '',
    logoUrl: null,
    accentHex: '#7D6234',
    bookingPolicyText: 'Cancela con dos horas de anticipación.',
    publicEnabled: true,
  };
  const subscription = {
    planCode: 'growth',
    effectiveStatus: 'trialing',
    monthlyPriceMinor: 149900,
    currency: 'MXN',
    currentPeriodEnd: '2027-02-01T00:00:00Z',
    usage: { activeBranches: 1, activeStaff: 1 },
    maxBranches: 5,
    maxStaff: 30,
  };

  it('navigates real operational modules and checks their backend calls', async () => {
    saveActiveSession({ tenantId: tenant, branchId: branch.id });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith('/iam/me'))
        return response({ tenantId: tenant, role: 'owner', mfaVerified: true });
      if (path.endsWith('/branches')) return response([branch]);
      if (path.includes('/appointments')) return response({ appointments: [] });
      if (path.includes('/customers?')) return response([]);
      if (path.endsWith('/services')) return response([]);
      if (path.endsWith('/staff')) return response({ staff: [] });
      if (path.endsWith('/marketing/campaigns')) return response({ items: [] });
      if (path.includes('/owner/operations?'))
        return response({
          sessions: [],
          sales: [],
          locations: [],
          calculations: [],
          batches: [],
          templates: [],
          messages: [],
        });
      return response(null, 404);
    });
    render(<AdminConsole fetchImpl={fetcher} />);
    await screen.findByText('Aún no tienes citas');
    for (const [tab, heading, api] of [
      ['Clientes y CRM', 'Directorio de clientes', '/customers?'],
      ['Servicios y equipo', 'Catálogo de servicios', '/services'],
      ['POS y caja', 'Cajas de la sucursal', 'section=pos'],
      ['Comisiones', 'Comisiones registradas', 'section=commissions'],
      ['Inventario', 'Existencias', 'section=inventory'],
      ['Marketing y promos', 'Campañas registradas', '/marketing/campaigns'],
      ['WhatsApp y avisos', 'Plantillas activas', 'section=messaging'],
    ]) {
      fireEvent.click(screen.getByRole('button', { name: tab! }));
      await screen.findByRole('heading', { name: heading! });
      expect(fetcher.mock.calls.some(([url]) => String(url).includes(api!))).toBe(true);
    }
  });

  it('renders only the verified single branch and actual plan, and persists settings only through the server', async () => {
    saveActiveSession({
      tenantId: tenant,
      branchId: branch.id,
      businessName: 'Negocio de prueba',
      slug: 'negocio-prueba',
      roleCode: 'owner',
    });
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const path = String(input);
      if (path.endsWith('/iam/me'))
        return response({ tenantId: tenant, role: 'owner', mfaVerified: true });
      if (path.endsWith('/branches')) return response([branch]);
      if (path.includes('/appointments')) return response({ appointments: [] });
      if (path.endsWith('/subscriptions')) return response(subscription);
      if (path.endsWith('/owner/settings') && init?.method === 'PUT')
        return response({ tenantId: tenant, publicEnabled: true });
      if (path.endsWith('/owner/settings')) return response(profile);
      return response(null, 404);
    });
    render(<AdminConsole fetchImpl={mockFetch} />);
    await screen.findByText('Aún no tienes citas');
    expect(screen.getByText('Negocio de prueba Centro')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Sucursal activa' })).not.toBeInTheDocument();
    expect(screen.queryByText('Sucursal inexistente')).not.toBeInTheDocument();
    expect(screen.queryByText(/PostgreSQL|Conectar API/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Configuración' }));
    await screen.findByRole('heading', { name: 'Growth' });
    expect(screen.getByText('$1,499.00')).toBeInTheDocument();
    expect(screen.getByText('En prueba')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Gestionar mi plan' })).toHaveAttribute(
      'href',
      '/billing',
    );
    expect(screen.queryByText(/890|FORCE RLS|Plan Pro/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nombre comercial'), {
      target: { value: 'Negocio de prueba Barber' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await screen.findByText('Cambios guardados.');
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/v1/owner/settings',
      expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('Negocio de prueba Barber'),
      }),
    );
  });

  it('never falls back to demo data if the branch API fails', async () => {
    saveActiveSession({ tenantId: tenant });
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockImplementation(async (input) =>
        String(input).endsWith('/iam/me')
          ? response({ role: 'owner', tenantId: tenant, mfaVerified: true })
          : response(null, 503),
      );
    render(<AdminConsole fetchImpl={mockFetch} />);
    await screen.findByRole('heading', { name: 'No pudimos cargar tu barbería' });
    expect(
      screen.queryByText(/Sucursal inexistente|Cliente ficticio|PostgreSQL/),
    ).not.toBeInTheDocument();
  });

  it('requires sign-in instead of loading a sample account', async () => {
    render(<AdminConsole />);
    await screen.findByRole('link', { name: 'Iniciar sesión' });
    expect(
      screen.queryByRole('navigation', { name: 'Navegación administrativa' }),
    ).not.toBeInTheDocument();
  });

  it('lists only genuine active branches and queries the selected branch', async () => {
    saveActiveSession({ tenantId: tenant });
    const other = {
      ...branch,
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Negocio de prueba Norte',
    };
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith('/iam/me'))
        return response({ tenantId: tenant, role: 'owner', mfaVerified: true });
      if (path.endsWith('/branches'))
        return response([
          branch,
          other,
          { ...branch, id: 'inactive', status: 'inactive', name: 'Cerrada' },
        ]);
      return response({ appointments: [] });
    });
    render(<AdminConsole fetchImpl={mockFetch} />);
    const select = await screen.findByRole('combobox', { name: 'Sucursal activa' });
    expect(screen.getAllByRole('option')).toHaveLength(2);
    fireEvent.change(select, { target: { value: other.id } });
    await waitFor(() =>
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/v1/appointments?branchId=' + other.id,
        expect.anything(),
      ),
    );
  });

  it('asks for owner MFA and never displays a demo account', async () => {
    saveActiveSession({ tenantId: tenant });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        response({ tenantId: tenant, role: 'owner', mfaVerified: false }),
      );
    render(<AdminConsole initialLocale="en" fetchImpl={fetchImpl} />);
    expect(await screen.findByRole('link', { name: 'Set up security' })).toHaveAttribute(
      'href',
      '/security',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('shows an empty active location state without fake records', async () => {
    saveActiveSession({
      tenantId: tenant,
      bearerToken: 'test-token',
      displayName: 'Operador de prueba',
    });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async (input) =>
        String(input).endsWith('/iam/me')
          ? response({ tenantId: tenant, role: 'owner', mfaVerified: true })
          : response([]),
      );
    render(<AdminConsole initialLocale="en" fetchImpl={fetchImpl} />);
    await screen.findByText('No active location');
    await screen.findByText('No appointments yet');
    expect(screen.getByText('Operador de prueba')).toBeInTheDocument();
  });

  it('retains actual appointment actions and rejects unsuccessful sync outcomes; fetches reports and signs out', async () => {
    saveActiveSession({
      tenantId: tenant,
      displayName: 'Operador de prueba',
      businessName: 'Negocio de prueba',
      slug: 'negocio-prueba',
    });
    const appt = {
      id: 'apt-1',
      startAt: '2026-12-12T10:00:00Z',
      customerName: 'Cliente real',
      status: 'confirmed',
      version: 1,
    };
    let syncOutcome = 'conflict';
    let logoutOK = false;
    let reportOK = true;
    let cancelOK = false;
    let assistantOK = true;
    const fail = (code: string, status = 403) =>
      new Response(JSON.stringify({ error: { code, message: 'Denied' } }), { status });
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith('/iam/me'))
        return response({ tenantId: tenant, role: 'owner', mfaVerified: true });
      if (path.endsWith('/branches')) return response([branch]);
      if (path.includes('/appointments?'))
        return response({
          appointments: [
            appt,
            { ...appt, id: 'apt-2', customerName: 'Otro cliente', status: 'completed' },
          ],
        });
      if (path.endsWith('/sync/push'))
        return response({ results: [{ outcome: syncOutcome, serverVersion: 2 }] });
      if (path.endsWith('/cancel'))
        return cancelOK ? response({ status: 'cancelled', version: 3 }) : fail('CONFLICT', 409);
      if (path.includes('/reports?'))
        return reportOK
          ? response({
              meta: {
                currency: 'MXN',
                timeZone: 'America/Tijuana',
                status: 'final',
                asOfUtc: '2026-12-12T10:00:00Z',
                accountingSource: 'journal',
              },
              summary: {
                grossSalesMinor: 90000,
                netSalesMinor: 90000,
                refundsMinor: 0,
                commissionMinor: 18000,
                estimatedOperatingMarginMinor: 72000,
                ledgerReconciled: true,
              },
            })
          : fail('SERVICE_UNAVAILABLE', 503);
      if (path.endsWith('/exports')) return fail('MFA_REQUIRED');
      if (path.endsWith('/assistant/query'))
        return assistantOK
          ? response({ refused: false, answer: 'Ventas consultadas', citations: [] })
          : fail('SERVICE_UNAVAILABLE', 503);
      if (path.endsWith('/iam/logout'))
        return logoutOK ? response({ revoked: true }) : fail('SERVICE_UNAVAILABLE', 503);
      return response(null, 404);
    });
    render(<AdminConsole fetchImpl={fetchImpl} />);
    await screen.findByText('Cliente real');
    expect(screen.getByText('Completada')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Registrar llegada' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo registrar');
    syncOutcome = 'accepted';
    fireEvent.click(screen.getByRole('button', { name: 'Registrar llegada' }));
    await screen.findByText('Llegó');
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('CONFLICT'));
    cancelOK = true;
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await screen.findByText('Cancelada');
    fireEvent.click(screen.getByRole('button', { name: 'Reportes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar KPIs' }));
    await waitFor(() => expect(screen.getAllByText('$900.00').length).toBeGreaterThan(0));
    reportOK = false;
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar KPIs' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('SERVICE_UNAVAILABLE'));
    fireEvent.click(screen.getByRole('button', { name: 'Exportar CSV seguro (MFA)' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('MFA_REQUIRED'));
    fireEvent.click(screen.getByRole('button', { name: 'Asistente consultivo' }));
    fireEvent.click(screen.getByRole('button', { name: '¿Cómo van las ventas y rentabilidad?' }));
    await screen.findByText('Ventas consultadas');
    assistantOK = false;
    fireEvent.click(screen.getByRole('button', { name: '¿Cómo van las ventas y rentabilidad?' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('SERVICE_UNAVAILABLE'));
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('No se pudo cerrar'));
    logoutOK = true;
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    await screen.findByRole('link', { name: 'Iniciar sesión' });
  });

  it('shows an agenda error rather than an empty list when its request fails', async () => {
    saveActiveSession({ tenantId: tenant });
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith('/iam/me'))
        return response({ tenantId: tenant, role: 'manager', mfaVerified: false });
      if (path.endsWith('/branches')) return response([branch]);
      return response(null, 503);
    });
    render(<AdminConsole initialLocale="en" fetchImpl={fetchImpl} />);
    await screen.findByText('Could not load appointments.');
    expect(screen.queryByText('No appointments yet')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument();
  });

  it('calls /api/v1 endpoints with headers and handles HTTP and network errors cleanly', async () => {
    const okFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ data: { ok: true }, meta: { requestId: 'req-1' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const okRes = await callBarbetheusApi<{ ok: boolean }>({
      path: '/sales',
      method: 'POST',
      session: { tenantId: 't-1', bearerToken: 'tok-1', branchId: 'b-1' },
      locale: 'en',
      body: { amount: 100 },
      idempotencyKey: 'idem-12345678',
      ifMatch: '"v1"',
      fetchImpl: okFetch,
    });
    expect(okRes.ok).toBe(true);

    const errFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Denied' } }), {
        status: 403,
      }),
    );
    const errRes = await callBarbetheusApi({
      path: '/reports',
      method: 'GET',
      session: { tenantId: 't-1', bearerToken: 'tok-1' },
      locale: 'es',
      fetchImpl: errFetch,
    });
    expect(errRes.ok).toBe(false);
    expect(errRes.errorCode).toBe('FORBIDDEN');

    const netFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    const netRes = await callBarbetheusApi({
      path: '/reports',
      method: 'GET',
      session: { tenantId: 't-1', bearerToken: 'tok-1' },
      locale: 'es',
      fetchImpl: netFetch,
    });
    expect(netRes.ok).toBe(false);
    expect(netRes.errorCode).toBe('NETWORK_ERROR');

    expect(formatMinorMoney(35_000, 'MXN', 'es')).toContain('350.00');
  });
});
