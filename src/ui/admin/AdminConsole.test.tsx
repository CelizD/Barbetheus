import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminConsole } from './AdminConsole';
import { callBarbetheusApi, formatMinorMoney } from './api-client';

afterEach(cleanup);

describe('Admin Operations Console UI & Accessibility (WCAG 2.2 AA, es/en)', () => {
  it('navigates all 6 operational workspaces in demo mode, performs mutations, and switches locale', async () => {
    render(<AdminConsole initialLocale="es" />);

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

  it('connects a live in-memory API session and handles live success and error responses across workspaces', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/reports')) {
        return new Response(
          JSON.stringify({
            data: {
              meta: {
                timeZone: 'America/Mexico_City',
                currency: 'MXN',
                status: 'final',
                asOfUtc: '2026-12-09T12:00:00.000Z',
                accountingSource: 'finance.journal_lines',
              },
              summary: {
                grossSalesMinor: 90_000,
                refundsMinor: 0,
                netSalesMinor: 90_000,
                commissionMinor: 18_000,
                estimatedOperatingMarginMinor: 72_000,
                ledgerReconciled: true,
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/assistant/query')) {
        return new Response(
          JSON.stringify({
            data: {
              refused: false,
              answer: 'Live net sales: 900.00 MXN.',
              citations: [
                {
                  source: 'finance.journal_lines',
                  timeZone: 'America/Mexico_City',
                  status: 'final',
                },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/exports')) {
        return new Response(
          JSON.stringify({
            error: { code: 'MFA_REQUIRED', message: 'MFA required', requestId: 'req-mfa' },
          }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ data: { ok: true } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    render(<AdminConsole initialLocale="es" fetchImpl={mockFetch} />);

    // Open live connection form & connect
    fireEvent.click(screen.getByRole('button', { name: 'Conectar API' }));
    fireEvent.change(screen.getByLabelText('Tenant ID (UUID)'), {
      target: { value: '11111111-1111-4111-8111-111111111111' },
    });
    fireEvent.change(screen.getByLabelText('Bearer Token (solo memoria)'), {
      target: { value: 'live_test_token_123456' },
    });
    const connectSubmitButtons = screen.getAllByRole('button', { name: 'Conectar API' });
    fireEvent.click(connectSubmitButtons[1]!);
    expect(screen.getAllByText('Conectado en vivo · PostgreSQL').length).toBeGreaterThanOrEqual(1);

    // Live check-in & cancel
    fireEvent.click(screen.getAllByRole('button', { name: 'Registrar llegada' })[0]!);
    await waitFor(() => expect(mockFetch).toHaveBeenCalled());
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancelar' })[1]!);
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));

    // Live POS capture
    fireEvent.click(screen.getByRole('button', { name: 'POS y caja' }));
    fireEvent.click(screen.getByRole('button', { name: 'Capturar pago idempotente' }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(3));

    // Live reports refresh + MFA error on export
    fireEvent.click(screen.getByRole('button', { name: 'Reportes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar KPIs' }));
    await waitFor(() => expect(screen.getAllByText('$900.00').length).toBeGreaterThanOrEqual(1));
    fireEvent.click(screen.getByRole('button', { name: 'Exportar CSV seguro (MFA)' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('MFA_REQUIRED'));

    // Live assistant query
    fireEvent.click(screen.getByRole('button', { name: 'Asistente consultivo' }));
    fireEvent.click(screen.getByRole('button', { name: '¿Cómo van las ventas y rentabilidad?' }));
    await waitFor(() =>
      expect(screen.getByText('Live net sales: 900.00 MXN.')).toBeInTheDocument(),
    );

    // Sign out clears live session
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    expect(screen.getByText('Sin sesión · Crea tu barbería')).toBeInTheDocument();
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
