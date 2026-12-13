import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LegacyPublicBooking } from './LegacyPublicBooking';
import { LiveQueue } from './LiveQueue';
import { PublicCatalogOnly, PublicFeatureUnavailable } from './PublicCatalogOnly';
import { saveActiveSession } from '@/ui/auth/session-store';
import type { PublicPortalCatalog } from '@/modules/core';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});
const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
const failure = (status: number) =>
  new Response(JSON.stringify({ error: { code: 'ERROR' } }), { status });
const catalog: PublicPortalCatalog = {
  tenantSlug: 'test-shop',
  branding: {
    displayName: 'Test shop',
    tagline: 'Real services',
    accentHex: '#123456',
    logoUrl: null,
    bookingPolicyText: 'Cancel with notice',
  },
  branches: [
    {
      id: 'branch-one',
      name: 'Branch one',
      code: 'one',
      timeZone: 'America/Tijuana',
      currency: 'MXN',
    },
    {
      id: 'branch-two',
      name: 'Branch two',
      code: 'two',
      timeZone: 'America/Tijuana',
      currency: 'MXN',
    },
    {
      id: 'branch-three',
      name: 'Not eligible',
      code: 'three',
      timeZone: 'America/Tijuana',
      currency: 'MXN',
    },
  ],
  services: [
    {
      id: 'service-one',
      code: 'one',
      name: 'Haircut',
      description: 'Test description',
      durationMinutes: 30,
      priceMinor: 35000,
      currency: 'MXN',
      branchIds: ['branch-one'],
    },
    {
      id: 'service-two',
      code: 'two',
      name: 'Beard',
      description: '',
      durationMinutes: 15,
      priceMinor: 10000,
      currency: 'MXN',
      branchIds: ['branch-two'],
    },
  ],
};
describe('Live waiting-room screen and guest surfaces', () => {
  it('requires a session and a real selected branch', async () => {
    render(<LiveQueue slug="test-shop" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Inicia sesión');
    expect(screen.getByRole('link')).toHaveAttribute('href', '/login');
  });
  it('shows actual non-identifying turn data, polls and clears stale information on errors', async () => {
    const queue = {
      branchName: 'Test branch',
      updatedAt: '2030-01-01T12:00:00Z',
      turns: [
        { folio: 'ABCD1234', status: 'in_service', startAt: '2030-01-01T11:50:00Z' },
        { folio: 'DCBA4321', status: 'checked_in', startAt: '2030-01-01T12:00:00Z' },
      ],
    };
    saveActiveSession({ tenantId: 'test-tenant', branchId: 'test-branch' });
    const mock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(queue))
      .mockResolvedValueOnce(failure(503))
      .mockResolvedValueOnce(failure(403))
      .mockResolvedValueOnce(json({ ...queue, turns: [] }));
    vi.useFakeTimers();
    render(<LiveQueue slug="test-shop" branchId="test-branch" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByText('ABCD1234')).toBeInTheDocument();
    expect(screen.getByText('DCBA4321')).toBeInTheDocument();
    expect(String(mock.mock.calls[0]?.[0])).toContain('branchId=test-branch');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo actualizar');
    expect(screen.queryByText('ABCD1234')).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('No hay una sesión autorizada');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(screen.getAllByText('No hay turnos.')).toHaveLength(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it('selects only eligible branches and searches with the real branch UUID', async () => {
    const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json({ slots: [] }));
    render(<LegacyPublicBooking catalog={catalog} eligibleIds={['branch-one', 'branch-two']} />);
    const branch = screen.getByLabelText('Sucursal');
    expect(within(branch).queryByText('Not eligible')).not.toBeInTheDocument();
    expect(screen.getByText(/La forma de pago se muestra/)).toBeInTheDocument();
    fireEvent.change(branch, { target: { value: 'branch-two' } });
    const service = screen.getByLabelText('Servicio');
    expect(within(service).queryByText(/Haircut/)).not.toBeInTheDocument();
    fireEvent.change(service, { target: { value: 'service-two' } });
    fireEvent.change(screen.getByLabelText('Fecha'), { target: { value: '2030-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Consultar horarios' }));
    await screen.findByText('No hay horarios para esta fecha.');
    expect(String(mock.mock.calls[0]?.[0])).toContain('branchId=branch-two');
  });
  it('shows the quote for a Stripe test reservation and rejects a redirect to a foreign host', async () => {
    const depositQuote = {
      depositMinor: 8750,
      serviceTotalMinor: 35000,
      currency: 'MXN',
      freeCancelHours: 4,
      noShowForfeit: true,
      testMode: true,
    };
    const slot = {
      resourceId: 'barber-test',
      resourceName: 'Test barber',
      startAt: '2030-01-01T18:00:00Z',
      endAt: '2030-01-01T18:30:00Z',
      slotToken: 'synthetic-slot-token',
      depositQuote,
    };
    const mock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ slots: [slot] }))
      .mockResolvedValueOnce(
        json({
          id: 'pending',
          status: 'pending',
          testMode: true,
          checkoutUrl: 'https://example.test/unsafe',
        }),
      );
    render(<LegacyPublicBooking catalog={catalog} eligibleIds={['branch-one']} />);
    fireEvent.change(screen.getByLabelText('Servicio'), { target: { value: 'service-one' } });
    fireEvent.change(screen.getByLabelText('Fecha'), { target: { value: '2030-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Consultar horarios' }));
    fireEvent.click(await screen.findByRole('radio'));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Synthetic guest' } });
    fireEvent.change(screen.getByLabelText('Teléfono'), { target: { value: '5550001234' } });
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'guest@example.test' } });
    expect(screen.getByText('Anticipo · Stripe en modo de prueba')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Acepto el importe/));
    fireEvent.click(screen.getByRole('button', { name: 'Continuar a Stripe (prueba)' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se recibió un enlace de pago válido.',
    );
    expect(screen.queryByText('¡Cita confirmada!')).not.toBeInTheDocument();
    const acceptedDeposit = {
      depositMinor: 8750,
      serviceTotalMinor: 35000,
      currency: 'MXN',
      freeCancelHours: 4,
      noShowForfeit: true,
    };
    expect(JSON.parse(String(mock.mock.calls[1]?.[1]?.body))).toMatchObject({ acceptedDeposit });
  });
  it('kiosk resets successfully confirmed reservation and does not promise notifications', async () => {
    const slot = {
      resourceId: 'barber-test',
      resourceName: 'Test barber',
      startAt: '2030-01-01T18:00:00Z',
      endAt: '2030-01-01T18:30:00Z',
      slotToken: 'synthetic-slot-token',
    };
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ slots: [slot] }))
      .mockResolvedValueOnce(
        json({
          id: 'test-confirmation',
          status: 'confirmed',
          startAt: slot.startAt,
          endAt: slot.endAt,
        }),
      );
    render(<LegacyPublicBooking catalog={catalog} eligibleIds={['branch-one']} kiosk />);
    fireEvent.change(screen.getByLabelText('Servicio'), { target: { value: 'service-one' } });
    fireEvent.change(screen.getByLabelText('Fecha'), { target: { value: '2030-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Consultar horarios' }));
    fireEvent.click(await screen.findByRole('radio'));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Synthetic guest' } });
    fireEvent.change(screen.getByLabelText('Teléfono'), { target: { value: '5550001234' } });
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'guest@example.test' } });
    expect(screen.queryByText(/Recibir confirmación/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar reserva' }));
    await screen.findByText('¡Cita confirmada!');
    fireEvent.click(screen.getByRole('button', { name: 'Nueva reserva' }));
    expect(screen.queryByText(/test-confirmation/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Servicio')).toHaveValue('');
  });
  it('shows real catalog while bookings or features are unavailable', () => {
    const { rerender } = render(<PublicCatalogOnly catalog={catalog} />);
    expect(screen.getByText('Real services')).toBeInTheDocument();
    expect(screen.getByText('Test description')).toBeInTheDocument();
    rerender(
      <PublicCatalogOnly
        catalog={{ ...catalog, branding: { ...catalog.branding, tagline: '' }, services: [] }}
      />,
    );
    expect(screen.getByText('No hay servicios publicados.')).toBeInTheDocument();
    rerender(<PublicFeatureUnavailable slug="test-shop" title="Portal del cliente" />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '/book/test-shop');
  });
  it('cancels a late queue fetch on unmount', async () => {
    saveActiveSession({ tenantId: 'test-tenant', branchId: 'test-branch' });
    let resolve!: (response: Response) => void;
    const mock = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(
      new Promise<Response>((r) => {
        resolve = r;
      }),
    );
    const mounted = render(<LiveQueue slug="test-shop" />);
    await waitFor(() => expect(mock).toHaveBeenCalledTimes(1));
    mounted.unmount();
    await act(async () =>
      resolve(json({ branchName: 'ignored', turns: [], updatedAt: '2030-01-01' })),
    );
    expect(screen.queryByText('ignored')).not.toBeInTheDocument();
  });
});
