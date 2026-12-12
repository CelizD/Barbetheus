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
  it('navigates all 6 operational workspaces in demo mode, performs mutations, and switches locale', async () => {
    render(<AdminConsole initialLocale="es" demoMode />);

    // Branch selector
    fireEvent.change(screen.getByLabelText('Sucursal activa'), {
      target: { value: 'Sucursal Condesa' },
    });

    // 1. Agenda check-in, cancel, Week/Month views & barber break block
    expect(screen.getByRole('heading', { name: 'Agenda y reservaciones' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Semana' }));
    expect(screen.getByLabelText('Vista semanal')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mes' }));
    expect(screen.getByLabelText('Vista mensual')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Día' }));

    fireEvent.change(screen.getByLabelText('Descanso / comida / tarea interna'), {
      target: { value: 'Comida 14:00' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Bloquear horario' }));
    expect(screen.getByRole('status')).toHaveTextContent('Comida 14:00');

    const checkInButtons = screen.getAllByRole('button', { name: 'Registrar llegada' });
    fireEvent.click(checkInButtons[0]!);
    expect(screen.getByRole('status')).toHaveTextContent('Llegada registrada');

    const cancelButtons = screen.getAllByRole('button', { name: 'Cancelar' });
    fireEvent.click(cancelButtons[1]!);
    expect(screen.getByRole('status')).toHaveTextContent('Cita cancelada');

    // 2. POS & Cash: add service, toggle cash, capture payment
    fireEvent.click(screen.getByRole('button', { name: 'POS y caja' }));
    expect(screen.getByRole('heading', { name: 'Punto de venta y caja' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /\+ Agregar servicio al ticket/i }));
    fireEvent.change(screen.getByLabelText('Método de pago'), { target: { value: 'cash' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar caja (ETag)' }));
    expect(screen.getByText('Caja cerrada')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir sesión de caja' }));
    fireEvent.click(screen.getByRole('button', { name: 'Capturar pago idempotente' }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Idempotency-Key');
    });

    // 3. Commissions batch liquidation
    fireEvent.click(screen.getByRole('button', { name: 'Comisiones' }));
    expect(
      screen.getByRole('heading', { name: 'Motor de comisiones versionado' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Liquidar lote pendiente' }));
    expect(screen.getByRole('status')).toHaveTextContent('BR-046');

    // 4. Inventory receive +5 units & supplier purchase order (Wave 2)
    fireEvent.click(screen.getByRole('button', { name: 'Inventario' }));
    expect(
      screen.getByRole('heading', { name: 'Inventario y transferencias' }),
    ).toBeInTheDocument();
    const receiveBtns = screen.getAllByRole('button', { name: 'Recibir +5 uds' });
    fireEvent.click(receiveBtns[0]!);
    expect(screen.getByRole('status')).toHaveTextContent('purchase_in');
    fireEvent.change(screen.getByLabelText('Proveedor'), {
      target: { value: 'Proveedor Sur' },
    });
    fireEvent.change(screen.getByLabelText('Insumos / productos'), {
      target: { value: '12x Cera mate' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Crear orden' }));
    expect(screen.getByText('Proveedor Sur')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Marcar recibida' })[0]!);
    expect(screen.getByText('Recibida')).toBeInTheDocument();

    // 5. Reports refresh, CSV export & Operating Expenses P&L (Wave 2)
    fireEvent.click(screen.getByRole('button', { name: 'Reportes' }));
    expect(screen.getByText('Libro conciliado (BR-068)')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Concepto del gasto'), {
      target: { value: 'Recibo de luz' },
    });
    fireEvent.change(screen.getByLabelText('Monto (MXN)'), {
      target: { value: '450' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar gasto' }));
    expect(screen.getByRole('status')).toHaveTextContent('Gasto operativo registrado.');
    fireEvent.click(screen.getByRole('button', { name: '30d' }));
    expect(screen.getByText('Comparativa multi-sucursal')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar KPIs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Exportar CSV seguro (MFA)' }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('report.exported');
    });

    // 6. Advisory assistant: grounded query, custom form submit, and BR-071 refusal
    fireEvent.click(screen.getByRole('button', { name: 'Asistente consultivo' }));
    fireEvent.click(screen.getByRole('button', { name: '¿Cómo van las ventas y rentabilidad?' }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Ventas netas:');
    });

    fireEvent.change(screen.getByLabelText('Consulta analítica'), {
      target: { value: 'Resumen de ocupación' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Consultar' }));

    fireEvent.click(
      screen.getByRole('button', { name: 'Cancela las citas y reembolsa los pagos' }),
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('BR-071');
    });

    // 7. Locale switch ES -> EN and ask in English
    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
    expect(
      screen.getByRole('heading', { name: 'Read-only advisory assistant' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'How are sales and profitability?' }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Net sales:');
    });
  });

  const tenant = '11111111-1111-4111-8111-111111111111';
  const branch = {
    id: '22222222-2222-4222-8222-222222222222',
    tenantId: tenant,
    name: 'Zeus Centro',
    status: 'active',
    timeZone: 'America/Tijuana',
    currency: 'MXN',
  };
  const response = (data: unknown, status = 200) =>
    new Response(JSON.stringify({ data }), { status });
  const profile = {
    displayName: 'Zeus',
    slug: 'zeus',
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

  it('renders only the verified single branch and actual plan, and persists settings only through the server', async () => {
    saveActiveSession({
      tenantId: tenant,
      branchId: branch.id,
      businessName: 'Zeus',
      slug: 'zeus',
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
    expect(screen.getByText('Zeus Centro')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Sucursal activa' })).not.toBeInTheDocument();
    expect(screen.queryByText('Sucursal Roma Norte')).not.toBeInTheDocument();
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
      target: { value: 'Zeus Barber' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await screen.findByText('Cambios guardados.');
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/v1/owner/settings',
      expect.objectContaining({ method: 'PUT', body: expect.stringContaining('Zeus Barber') }),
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
    expect(screen.queryByText(/Sucursal Roma|Diego Morales|PostgreSQL/)).not.toBeInTheDocument();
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
    const other = { ...branch, id: '33333333-3333-4333-8333-333333333333', name: 'Zeus Norte' };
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
    saveActiveSession({ tenantId: tenant, bearerToken: 'test-token', displayName: 'Alex' });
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
    expect(screen.getByText('Alex')).toBeInTheDocument();
  });

  it('retains actual appointment actions and rejects unsuccessful sync outcomes; fetches reports and signs out', async () => {
    saveActiveSession({
      tenantId: tenant,
      displayName: 'Alex',
      businessName: 'Zeus',
      slug: 'zeus',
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
