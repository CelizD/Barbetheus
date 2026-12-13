/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GrowthWorkspace } from './GrowthWorkspace';
import type { GrowthDashboard } from '@/modules/crm/application/growth-service';

const session = { tenantId: 'synthetic-tenant', branchId: 'synthetic-branch' };
const fixture: GrowthDashboard = {
  branch: {
    id: 'synthetic-branch',
    name: 'Synthetic location',
    currency: 'MXN',
    timeZone: 'America/Tijuana',
  },
  alerts: { appointments: 3, cancellations: 1, inventory: 2, openSales: 1, billing: 'active' },
  retention: { enabled: true, recurrent: 7, recovered: 4, inactive: 2, due: 6 },
  loyalty: { enabled: true, pointsPerVisit: 10, rewardPoints: 20, rewardName: 'Synthetic reward' },
  customers: [{ id: 'synthetic-customer', name: 'Synthetic client', points: 30 }],
  eligibleVisits: [
    { id: 'synthetic-visit', customer: 'Synthetic client', startAt: '2026-12-01T10:00:00Z' },
  ],
  services: [{ id: 'synthetic-service', name: 'Synthetic haircut' }],
  waitlist: [
    {
      id: 'synthetic-entry',
      customer: 'Synthetic client',
      service: 'Synthetic haircut',
      date: '2026-12-30',
      cancellations: 2,
    },
  ],
  offers: [
    {
      id: 'synthetic-offer',
      name: 'Synthetic offer',
      credits: 4,
      priceMinor: '40000',
      currency: 'MXN',
    },
  ],
  memberships: [
    {
      id: 'synthetic-membership',
      customer: 'Synthetic client',
      name: 'Synthetic package',
      remaining: 2,
      status: 'active',
    },
  ],
  reviews: [
    {
      id: 'synthetic-review',
      rating: 5,
      comment: 'Synthetic feedback',
      createdAt: '2026-12-01T10:00:00Z',
    },
  ],
  margin: [
    {
      dimension: 'barber',
      name: 'Synthetic barber',
      currency: 'MXN',
      revenue: '15000',
      commission: '20000',
    },
    {
      dimension: 'service',
      name: 'Synthetic haircut',
      currency: 'USD',
      revenue: '12345',
      commission: '2000',
    },
  ],
  excludedSales: 1,
};
const response = (data: unknown) =>
  new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
const failure = () =>
  new Response(
    JSON.stringify({ error: { message: 'Server error', code: 'SERVICE_UNAVAILABLE' } }),
    { status: 503 },
  );
function mockApi(data: GrowthDashboard = fixture) {
  const operations: unknown[] = [];
  const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      operations.push(body);
      if (body.operation) return response({ saved: true });
    }
    return response(data);
  });
  return { fetcher, operations };
}
afterEach(() => cleanup());
describe('owner growth workspace', () => {
  it('shows live counts, navigation, cancellation opportunities, membership details, verified feedback and exact currency margin', async () => {
    const { fetcher } = mockApi();
    const navigate = vi.fn();
    render(
      <GrowthWorkspace
        session={session}
        branchId={session.branchId}
        locale="es"
        fetchImpl={fetcher}
        onNavigate={navigate}
      />,
    );
    await screen.findByText('Synthetic location');
    expect(screen.getByText('Recurrentes')).toBeVisible();
    fireEvent.click(screen.getAllByRole('button', { name: 'Revisar' })[0]!);
    expect(navigate).toHaveBeenCalledWith('agenda');
    fireEvent.click(screen.getByRole('button', { name: 'Ver suscripción' }));
    expect(navigate).toHaveBeenCalledWith('settings');
    fireEvent.click(screen.getByRole('button', { name: 'Lista de espera' }));
    expect(screen.getByText('2 cancelaciones coincidentes')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Ver agenda' }));
    expect(navigate).toHaveBeenCalledWith('agenda');
    fireEvent.click(screen.getByRole('button', { name: 'Membresías' }));
    expect(screen.getByText('Synthetic offer')).toBeVisible();
    expect(screen.getByText(/Synthetic package/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Encuestas' }));
    expect(screen.getByText('Synthetic feedback')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Rentabilidad' }));
    expect(screen.getByText('−MXN 50.00')).toBeVisible();
    expect(screen.getByText('USD 103.45')).toBeVisible();
  });
  it('saves loyalty settings, awards a real visit and searches and redeems with explicit operation key', async () => {
    const { fetcher, operations } = mockApi();
    render(<GrowthWorkspace session={session} locale="es" fetchImpl={fetcher} />);
    await screen.findByText('Synthetic location');
    fireEvent.click(screen.getByRole('button', { name: 'Puntos y premios' }));
    fireEvent.change(screen.getByLabelText('Puntos por cita completada'), {
      target: { value: '15' },
    });
    fireEvent.change(screen.getByLabelText('Puntos para canjear premio'), {
      target: { value: '25' },
    });
    fireEvent.change(screen.getByLabelText('Premio o beneficio'), {
      target: { value: 'Synthetic updated reward' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar programa' }));
    await waitFor(() =>
      expect(operations[0]).toMatchObject({
        operation: { action: 'loyalty-settings', pointsPerVisit: 15, rewardPoints: 25 },
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Guardar programa' })).toBeEnabled(),
    );
    fireEvent.change(screen.getByLabelText(/Cita completada/), {
      target: { value: 'synthetic-visit' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Otorgar' }));
    await waitFor(() =>
      expect(operations[1]).toMatchObject({
        operation: { action: 'earn', appointmentId: 'synthetic-visit' },
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Guardar programa' })).toBeEnabled(),
    );
    fireEvent.change(screen.getByLabelText('Buscar cliente'), { target: { value: 'Synthetic' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));
    await waitFor(() => expect(operations[2]).toEqual({ query: 'Synthetic' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Guardar programa' })).toBeEnabled(),
    );
    fireEvent.change(screen.getByLabelText('Cliente'), { target: { value: 'synthetic-customer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar canje' }));
    await waitFor(() =>
      expect(operations[3]).toMatchObject({
        operation: {
          action: 'redeem',
          customerId: 'synthetic-customer',
          operationId: expect.any(String),
        },
      }),
    );
  });
  it('persists new catalogue offers and waitlist entries with no payment or booking mutation; archives and cancels', async () => {
    const { fetcher, operations } = mockApi();
    render(
      <GrowthWorkspace
        session={session}
        branchId={session.branchId}
        locale="es"
        fetchImpl={fetcher}
      />,
    );
    await screen.findByText('Synthetic location');
    fireEvent.click(screen.getByRole('button', { name: 'Membresías' }));
    fireEvent.change(screen.getByLabelText('Nombre'), {
      target: { value: 'Synthetic monthly plan' },
    });
    fireEvent.change(screen.getByLabelText('Cortes mensuales'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText(/Precio mensual/), { target: { value: '299.50' } });
    expect(screen.getByText('MXN 299.50')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Crear oferta' }));
    await waitFor(() =>
      expect(operations[0]).toMatchObject({
        operation: { action: 'membership-offer', credits: 3, priceMinor: 29950 },
      }),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Archivar' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Archivar' }));
    await waitFor(() =>
      expect(operations[1]).toMatchObject({
        operation: { action: 'archive-offer', offerId: 'synthetic-offer' },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Lista de espera' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Quitar de espera' })).toBeEnabled(),
    );
    fireEvent.change(screen.getByLabelText('Cliente'), { target: { value: 'synthetic-customer' } });
    fireEvent.change(screen.getByLabelText('Servicio'), { target: { value: 'synthetic-service' } });
    fireEvent.change(screen.getByLabelText('Fecha preferida'), { target: { value: '2026-12-30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar a espera' }));
    await waitFor(() =>
      expect(operations[2]).toMatchObject({
        operation: {
          action: 'waitlist-add',
          customerId: 'synthetic-customer',
          serviceId: 'synthetic-service',
          date: '2026-12-30',
        },
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Quitar de espera' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Quitar de espera' }));
    await waitFor(() =>
      expect(operations[3]).toMatchObject({
        operation: { action: 'waitlist-cancel', entryId: 'synthetic-entry' },
      }),
    );
  });
  it('provides English empty states, a retry and no fabricated counts after unavailable API', async () => {
    const data = {
      ...fixture,
      alerts: { ...fixture.alerts, billing: null },
      retention: { ...fixture.retention, enabled: false },
      loyalty: null,
      waitlist: [],
      offers: [],
      memberships: [],
      reviews: [],
      margin: [],
    };
    const { fetcher } = mockApi(data);
    fetcher.mockImplementationOnce(async () => failure());
    render(<GrowthWorkspace session={session} locale="en" fetchImpl={fetcher} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Server error');
    expect(screen.queryByText('Synthetic location')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('No record');
    expect(screen.getByText(/Enable follow-up/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Memberships' }));
    expect(screen.getByText('No offers.')).toBeVisible();
    expect(screen.getByText('No recorded memberships.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Waitlist' }));
    expect(screen.getByText('No waiting clients.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Surveys' }));
    expect(screen.getByText('No verified responses yet.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Profitability' }));
    expect(screen.getAllByText('No eligible paid sales.')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Points & rewards' }));
    expect(screen.queryByRole('heading', { name: 'Award points' })).not.toBeInTheDocument();
    const form = screen.getByRole('heading', { name: 'Loyalty program' }).closest('form')!;
    fireEvent.click(within(form).getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('Reward or benefit'), {
      target: { value: 'Synthetic reward' },
    });
    fetcher.mockImplementationOnce(async () => failure());
    fireEvent.click(screen.getByRole('button', { name: 'Save program' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Server error');
  });
});
