import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BranchBookingPolicy } from './BranchBookingPolicy';
import { BookingSetupPanel } from './BookingSetupPanel';
import type { DepositPolicy } from '@/modules/booking/domain/deposits';
import type { BookingSetup } from '@/modules/booking/application/legacy-booking-setup';

const session = { tenantId: 'test-tenant', branchId: 'test-branch' };
const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
const error = (code: string, status = 403) =>
  new Response(JSON.stringify({ error: { code } }), { status });
const basePolicy: DepositPolicy & { configured: boolean; publicBookingEnabled: boolean } = {
  configured: false,
  publicBookingEnabled: false,
  enabled: true,
  mode: 'percent',
  percentBps: 2500,
  fixedAmountMinor: 0,
  currency: 'MXN',
  freeCancelHours: 4,
  noShowForfeit: true,
};
afterEach(cleanup);

describe('Real branch-specific configuration', () => {
  for (const locale of ['es', 'en'] as const) {
    const es = locale === 'es';
    it(
      'does not present an unpaid reservation option as saved until the owner persists it (' +
        locale +
        ')',
      async () => {
        let getCount = 0;
        let putCount = 0;
        const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (_path, init) => {
          if (init?.method === 'GET')
            return getCount++ === 0 ? error('MFA_REQUIRED') : json(basePolicy);
          return putCount++ === 0
            ? error('REAUTH_REQUIRED')
            : json({ ...basePolicy, configured: true, enabled: false, publicBookingEnabled: true });
        });
        render(<BranchBookingPolicy session={session} locale={locale} fetchImpl={fetchImpl} />);
        await screen.findByRole('alert');
        expect(screen.getByRole('link')).toHaveAttribute('href', '/security');
        fireEvent.click(screen.getByRole('button', { name: es ? 'Reintentar' : 'Retry' }));
        const selector = await screen.findByLabelText(es ? 'Forma de pago' : 'Payment option');
        expect(selector).toHaveValue('deposit');
        fireEvent.change(selector, { target: { value: 'shop' } });
        expect(
          screen.getByText(
            es ? 'No se aceptan reservas sin anticipo' : 'No reservations without a deposit',
          ),
        ).toBeInTheDocument();
        const save = screen.getByRole('button', {
          name: es ? 'Guardar política de reservas' : 'Save booking policy',
        });
        fireEvent.click(save);
        await screen.findByRole('alert');
        expect(screen.getByRole('link')).toHaveAttribute('href', '/security');
        fireEvent.click(save);
        await screen.findByText(es ? 'Política guardada.' : 'Policy saved.');
        expect(save).toBeDisabled();
        expect(JSON.parse(String(fetchImpl.mock.calls[3]?.[1]?.body))).toMatchObject({
          branchId: session.branchId,
          enabled: false,
        });
        expect(
          screen.getByText(es ? 'Pago en la barbería' : 'Pay at the shop'),
        ).toBeInTheDocument();
      },
    );

    it(
      'saves the exact branch/barber hours and service skills with retry and no invented staff (' +
        locale +
        ')',
      async () => {
        const data: BookingSetup = {
          branchName: 'Test branch',
          barbers: [
            { id: 'r1', name: 'Test barber' },
            { id: 'r2', name: 'Second barber' },
          ],
          services: [{ id: 's1', name: 'Test service', resourceIds: ['r2', 'inactive'] }],
          hours: [{ resourceId: 'r1', dayOfWeek: 2, startTime: '10:00', endTime: '17:00' }],
        };
        let getCount = 0;
        let putCount = 0;
        const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (_path, init) => {
          if (init?.method === 'GET')
            return getCount++ === 0 ? error('SERVICE_UNAVAILABLE', 503) : json(data);
          return putCount++ === 0 ? error('VALIDATION_ERROR', 400) : json({ saved: true });
        });
        render(
          <BookingSetupPanel
            session={session}
            branchId={session.branchId}
            locale={locale}
            fetchImpl={fetchImpl}
          />,
        );
        await screen.findByRole('alert');
        fireEvent.click(screen.getByRole('button', { name: es ? 'Reintentar' : 'Retry' }));
        await screen.findByText('Test branch');
        expect(
          screen.getByText(es ? 'Sin horario configurado.' : 'No hours configured.'),
        ).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText(es ? 'Horario de' : 'Hours for'), {
          target: { value: 'r1' },
        });
        expect(screen.getByLabelText(es ? 'Inicio' : 'Start')).toHaveValue('10:00');
        fireEvent.click(screen.getByRole('button', { name: es ? 'Añadir horario' : 'Add hours' }));
        const day = screen.getAllByLabelText(es ? 'Día' : 'Day')[1]!;
        fireEvent.change(day, { target: { value: '4' } });
        fireEvent.change(screen.getAllByLabelText(es ? 'Inicio' : 'Start')[1]!, {
          target: { value: '11:00' },
        });
        fireEvent.change(screen.getAllByLabelText(es ? 'Fin' : 'End')[1]!, {
          target: { value: '15:00' },
        });
        fireEvent.click(screen.getAllByRole('button', { name: es ? 'Quitar' : 'Remove' })[0]!);
        const save = screen.getByRole('button', { name: es ? 'Guardar horarios' : 'Save hours' });
        fireEvent.click(save);
        await screen.findByRole('alert');
        fireEvent.click(save);
        await screen.findByText(es ? 'Configuración guardada.' : 'Configuration saved.');
        await screen.findByText('Test branch');
        const body = JSON.parse(String(fetchImpl.mock.calls[3]?.[1]?.body));
        expect(body).toEqual({
          action: 'hours',
          resourceId: 'r1',
          hours: [{ dayOfWeek: 4, startTime: '11:00', endTime: '15:00' }],
        });
        fireEvent.change(screen.getByLabelText(es ? 'Servicio publicado' : 'Published service'), {
          target: { value: 's1' },
        });
        expect(screen.getByLabelText('Second barber')).toBeChecked();
        fireEvent.click(screen.getByLabelText('Second barber'));
        fireEvent.click(screen.getByLabelText('Test barber'));
        fireEvent.click(
          screen.getByRole('button', { name: es ? 'Guardar asignaciones' : 'Save assignments' }),
        );
        await waitFor(() =>
          expect(
            fetchImpl.mock.calls.some((call) =>
              String(call[1]?.body).includes('"resourceIds":["r1"]'),
            ),
          ).toBe(true),
        );
      },
    );
  }
  it('shows an honest empty state when no barbers or services exist', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        json({ branchName: 'Empty branch', barbers: [], services: [], hours: [] }),
      );
    render(
      <BookingSetupPanel
        session={session}
        branchId={session.branchId}
        locale="es"
        fetchImpl={fetchImpl}
      />,
    );
    await screen.findByText('Empty branch');
    expect(screen.getByText(/Crea al menos un barbero activo/)).toBeInTheDocument();
    expect(within(screen.getByLabelText('Servicio publicado')).getAllByRole('option')).toHaveLength(
      1,
    );
  });
  it('does not infer an owner opt-in from an inherited disabled deposit policy', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({ ...basePolicy, configured: true, enabled: false, publicBookingEnabled: false }),
      );
    render(<BranchBookingPolicy session={session} locale="en" fetchImpl={fetchImpl} />);
    const choice = await screen.findByLabelText('Payment option');
    expect(choice).toHaveValue('deposit');
    expect(screen.getByText('No reservations without a deposit')).toBeInTheDocument();
    fireEvent.change(choice, { target: { value: 'shop' } });
    expect(screen.getByRole('button', { name: 'Save booking policy' })).toBeEnabled();
  });
  it('handles revoked permissions without enabling a default policy', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(error('FORBIDDEN'));
    render(<BranchBookingPolicy session={session} locale="en" fetchImpl={fetchImpl} />);
    await screen.findByRole('alert');
    expect(screen.queryByLabelText('Payment option')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
  it('keeps a configured choice visible when a non-security save fails', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({ ...basePolicy, enabled: false, configured: true, publicBookingEnabled: true }),
      )
      .mockResolvedValueOnce(error('VALIDATION_ERROR', 400));
    render(<BranchBookingPolicy session={session} locale="en" fetchImpl={fetchImpl} />);
    const choice = await screen.findByLabelText('Payment option');
    expect(choice).toHaveValue('shop');
    fireEvent.change(choice, { target: { value: 'deposit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save booking policy' }));
    await screen.findByRole('alert');
    expect(screen.getByText('Pay at the shop')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
