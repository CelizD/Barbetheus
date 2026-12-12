import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicBookingFlow } from './PublicBookingFlow';

afterEach(cleanup);

const SLOT = {
  resourceId: 'r1',
  resourceName: 'Ana',
  startAt: '2030-01-10T16:00:00.000Z',
  endAt: '2030-01-10T16:30:00.000Z',
  slotToken: 'tok.sig',
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderFlow(fetchImpl: typeof fetch) {
  return render(
    <PublicBookingFlow
      slug="clasica"
      fetchImpl={fetchImpl}
      displayName="Barbería Clásica"
      tagline="Estilo tradicional"
      bookingPolicyText="Cancela con 2 horas de anticipación."
      branches={[
        { id: 'b1', name: 'Sucursal Roma', timeZone: 'America/Mexico_City', currency: 'MXN' },
      ]}
      services={[
        {
          id: 's1',
          name: 'Corte Clásico',
          description: 'Corte con tijera y navaja',
          durationMinutes: 30,
          priceMinor: 25000,
          currency: 'MXN',
          branchIds: ['b1'],
        },
      ]}
      locale="es"
    />,
  );
}

async function reachDetails() {
  fireEvent.click(screen.getByRole('button', { name: /Sucursal Roma/i }));
  fireEvent.click(screen.getByRole('button', { name: /Corte Clásico/i }));
  const slotButton = await screen.findByRole('button', { name: /\d{2}:\d{2}/ });
  fireEvent.click(slotButton);
  fireEvent.click(screen.getByRole('button', { name: /^Continuar$/ }));
}

describe('PublicBookingFlow (NFR-006, BR-022)', () => {
  it('books a real slot through the public API and shows the server reference', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/availability')) return jsonResponse(200, { data: [SLOT] });
      expect(url).toBe('/api/v1/public/clasica/appointments');
      const headers = init?.headers as Record<string, string>;
      expect(headers['Idempotency-Key']).toBeTruthy();
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body).toMatchObject({
        slotToken: 'tok.sig',
        customerName: 'Carlos López',
        email: 'carlos@example.com',
        transactionalConsent: true,
        marketingConsent: false,
      });
      return jsonResponse(201, {
        data: { appointmentId: 'appt-123', startAt: SLOT.startAt, endAt: SLOT.endAt },
      });
    }) as unknown as typeof fetch;
    renderFlow(fetchImpl);

    expect(screen.getByRole('heading', { level: 1, name: 'Barbería Clásica' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Pasos de reservación' })).toBeInTheDocument();
    expect(screen.queryByText(/VIP/i)).not.toBeInTheDocument();

    await reachDetails();

    fireEvent.click(screen.getByRole('button', { name: /Revisar reservación/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/Ingresa tu nombre completo/i);

    fireEvent.change(screen.getByLabelText(/Nombre completo/i), {
      target: { value: 'Carlos López' },
    });
    const checkboxes = screen.getAllByRole('checkbox');
    expect(checkboxes[0]).toBeChecked();
    expect(checkboxes[1]).not.toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: /Revisar reservación/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/correo o un teléfono/i);

    fireEvent.change(screen.getByLabelText(/Correo electrónico/i), {
      target: { value: 'carlos@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Revisar reservación/i }));

    expect(screen.getByText(/Cancela con 2 horas de anticipación/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Solicitar confirmación/i }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Cita confirmada/i));
    expect(screen.getByRole('status')).toHaveTextContent('appt-123');
  });

  it('returns to slot selection with an alert when the slot was taken (409)', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/availability')) return jsonResponse(200, { data: [SLOT] });
      return jsonResponse(409, { error: { code: 'SLOT_UNAVAILABLE' } });
    }) as unknown as typeof fetch;
    renderFlow(fetchImpl);
    await reachDetails();
    fireEvent.change(screen.getByLabelText(/Nombre completo/i), { target: { value: 'Carlos' } });
    fireEvent.change(screen.getByLabelText(/Correo electrónico/i), {
      target: { value: 'c@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Revisar reservación/i }));
    fireEvent.click(screen.getByRole('button', { name: /Solicitar confirmación/i }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/ya no está disponible/i),
    );
    expect(screen.getByRole('heading', { name: /Elige fecha y hora/i })).toBeInTheDocument();
  });

  it('shows an empty state when there are no slots', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, { data: [] })) as unknown as typeof fetch;
    renderFlow(fetchImpl);
    fireEvent.click(screen.getByRole('button', { name: /Sucursal Roma/i }));
    fireEvent.click(screen.getByRole('button', { name: /Corte Clásico/i }));
    expect(await screen.findByText(/No hay horarios disponibles/i)).toBeInTheDocument();
  });

  it('shows an error when availability cannot be loaded', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(500, {})) as unknown as typeof fetch;
    renderFlow(fetchImpl);
    fireEvent.click(screen.getByRole('button', { name: /Sucursal Roma/i }));
    fireEvent.click(screen.getByRole('button', { name: /Corte Clásico/i }));
    expect(await screen.findByText(/No pudimos cargar los horarios/i)).toBeInTheDocument();
  });

  it('filters by barber and reports throttling, validation and network failures', async () => {
    const other = { ...SLOT, resourceId: 'r2', resourceName: 'Beto', slotToken: 'tok2.sig' };
    const outcomes: Array<() => Response | Promise<Response>> = [
      () => jsonResponse(429, { error: { code: 'RATE_LIMITED' } }),
      () => jsonResponse(400, { error: { code: 'VALIDATION_ERROR' } }),
      () => {
        throw new Error('offline');
      },
    ];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/availability'))
        return jsonResponse(200, { data: [SLOT, other] });
      return outcomes.shift()!();
    }) as unknown as typeof fetch;
    renderFlow(fetchImpl);
    fireEvent.click(screen.getByRole('button', { name: /Sucursal Roma/i }));
    fireEvent.click(screen.getByRole('button', { name: /Corte Clásico/i }));
    await screen.findByRole('button', { name: /\d{2}:\d{2}/ });
    fireEvent.change(screen.getByLabelText(/Barbero/i), { target: { value: 'r2' } });
    fireEvent.click(await screen.findByRole('button', { name: /Beto/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Continuar$/ }));
    fireEvent.change(screen.getByLabelText(/Nombre completo/i), { target: { value: 'Carlos' } });
    fireEvent.change(screen.getByLabelText(/Teléfono/i), { target: { value: '+5215512345678' } });
    fireEvent.click(screen.getByRole('button', { name: /Revisar reservación/i }));
    for (const expected of [/Demasiados intentos/i, /No pudimos confirmar/i, /Sin conexión/i]) {
      fireEvent.click(screen.getByRole('button', { name: /Solicitar confirmación/i }));
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(expected));
    }
  });

  it('renders in English', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { data: [SLOT] }),
    ) as unknown as typeof fetch;
    render(
      <PublicBookingFlow
        slug="clasica"
        fetchImpl={fetchImpl}
        displayName="Classic"
        tagline="t"
        bookingPolicyText="p"
        branches={[{ id: 'b1', name: 'Roma', timeZone: 'America/Mexico_City', currency: 'MXN' }]}
        services={[
          {
            id: 's1',
            name: 'Cut',
            description: 'd',
            durationMinutes: 30,
            priceMinor: 25000,
            currency: 'MXN',
            branchIds: ['b1'],
          },
        ]}
        locale="en"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Roma/ }));
    fireEvent.click(screen.getByRole('button', { name: /Cut/ }));
    expect(
      await screen.findByRole('heading', { name: /Choose a date and time/i }),
    ).toBeInTheDocument();
  });
});
