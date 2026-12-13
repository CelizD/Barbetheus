/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveOperations } from './LiveOperations';
const session = { tenantId: 'tenant-a', branchId: 'branch-a' };
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const blankRetention = {
  settings: { enabled: false, intervalDays: 30, serviceIds: [] },
  services: [],
  counts: { pending: 0, soon: 0, contacted: 0, snoozed: 0, blocked: 0 },
  alerts: [],
  customers: [],
  nextCursor: null,
};
function withRetention(fetcher: typeof fetch): typeof fetch {
  return (input, init) =>
    String(input).endsWith('/customers/retention')
      ? Promise.resolve(response({ data: blankRetention }))
      : fetcher(input, init);
}
const props = {
  section: 'crm' as const,
  session,
  branchId: 'branch-a',
  currency: 'MXN' as const,
  locale: 'es' as const,
  role: 'owner',
};
afterEach(cleanup);
describe('Live operational forms', () => {
  it('reads persisted customers and does not report successful writes when API rejects them', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response({
          data: [
            {
              id: 'one',
              fullName: 'Cliente guardado',
              email: null,
              phone: null,
              status: 'active',
              pointsBalance: 0,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        response({ error: { code: 'CONFLICT', message: 'Cliente duplicado' } }, 409),
      );
    render(<LiveOperations {...props} fetchImpl={withRetention(fetcher)} />);
    expect(await screen.findByText('Cliente guardado')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nombre completo'), {
      target: { value: 'Nuevo cliente' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar cliente' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Cliente duplicado');
    expect(screen.queryByText('Registro guardado.')).not.toBeInTheDocument();
    expect(fetcher.mock.calls[1]?.[1]?.method).toBe('POST');
    expect(fetcher.mock.calls[1]?.[1]?.body).toContain('Nuevo cliente');
  });
  it('reconciles the real deposit and distinguishes a pending refund from money returned', async () => {
    const d = {
      appointmentId: 'appointment-test',
      startAt: '2030-01-01T18:00:00Z',
      appointmentStatus: 'confirmed',
      state: 'paid',
      currency: 'MXN',
      creditMinor: '8750',
      totalMinor: '35000',
      liveMode: false,
      refundRequested: false,
      refundSubmitted: false,
    };
    let current = d;
    const fetcher = vi.fn<typeof fetch>(async (url, opts) => {
      const path = String(url);
      if (path.includes('/owner/operations'))
        return response({ data: { sessions: [], sales: [], deposits: [current] } });
      if (path.endsWith('/services')) return response({ data: [] });
      if (path.endsWith('/bookings/deposit-recovery')) return response({ data: { state: 'paid' } });
      if (path.endsWith('/bookings/deposit-refund')) {
        expect(JSON.parse(String(opts?.body))).toEqual({
          appointmentId: d.appointmentId,
          reason: 'customer_request',
          confirmed: true,
        });
        current = { ...d, state: 'review', refundRequested: true, refundSubmitted: true };
        return response({ data: { state: 'review' } });
      }
      return response({ error: { code: 'NOT_FOUND' } }, 404);
    });
    render(<LiveOperations {...props} section="pos" fetchImpl={fetcher} />);
    await screen.findByText('Anticipo verificado');
    fireEvent.click(screen.getByRole('button', { name: 'Verificar con Stripe' }));
    await screen.findByText('Consulta con Stripe completada. Revisa el estado actualizado.');
    await screen.findByRole('heading', { name: 'Devolver anticipo de prueba' });
    fireEvent.change(screen.getByLabelText(/^Cita$/), { target: { value: d.appointmentId } });
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'customer_request' } });
    fireEvent.click(screen.getByLabelText(/Confirmo que quiero solicitar/));
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar devolución de prueba' }));
    expect(await screen.findByText('Devolución por verificar')).toBeInTheDocument();
    expect(screen.queryByText('Devolución verificada y cita cancelada.')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Solicitar devolución de prueba' }),
    ).not.toBeInTheDocument();
  });
  it('fails closed on load failures and prompts for identity verification', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response({ error: { code: 'MFA_REQUIRED', message: 'Verificación necesaria' } }, 403),
      );
    render(<LiveOperations {...props} fetchImpl={withRetention(fetcher)} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Verificación necesaria');
    expect(screen.getByRole('link', { name: 'Confirmar identidad' })).toHaveAttribute(
      'href',
      '/security',
    );
    expect(screen.queryByText('Directorio de clientes')).not.toBeInTheDocument();
  });
  it('registers successfully only after server confirmation and reloads actual records', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response({ data: [] }))
      .mockResolvedValueOnce(response({ data: { id: 'new' } }, 201))
      .mockResolvedValueOnce(
        response({
          data: [
            {
              id: 'new',
              fullName: 'Cliente nuevo',
              email: null,
              phone: null,
              status: 'active',
              pointsBalance: 0,
            },
          ],
        }),
      );
    render(<LiveOperations {...props} fetchImpl={withRetention(fetcher)} />);
    await screen.findByText('Nuevo cliente');
    fireEvent.change(screen.getByLabelText('Nombre completo'), {
      target: { value: 'Cliente nuevo' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar cliente' }));
    await waitFor(() => expect(screen.getByText('Registro guardado.')).toBeInTheDocument());
    expect(await screen.findByText('Cliente nuevo')).toBeInTheDocument();
  });
});
