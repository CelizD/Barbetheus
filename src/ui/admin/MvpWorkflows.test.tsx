// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MvpCash } from './MvpCash';
import { MvpCommissions } from './MvpCommissions';
import { MvpStaffPanel } from './MvpStaffPanel';
import { MvpCustomers } from './MvpCustomers';
import { MvpShopSettings } from './MvpShopSettings';
import { MvpAgenda } from './MvpAgenda';
import { MvpReports } from './MvpReports';
import { MvpBarberAgenda } from '../barber/MvpBarberAgenda';
import { MvpPublicBooking } from '../portal/MvpPublicBooking';

const api = vi.hoisted(() => vi.fn());
vi.mock('@/ui/auth/mvp-api', () => ({ mvpApi: api }));
vi.mock('@/ui/auth/session-store', () => ({ loadActiveSession: () => ({ roleCode: 'owner' }) }));

const date = '2026-12-12';
const timeZone = 'America/Tijuana';
const startAt = date + 'T18:00:00Z';
const endAt = date + 'T18:30:00Z';
const service = {
  id: 's1',
  name: 'Corte',
  description: '',
  category: 'haircut',
  active: true,
  durationMinutes: 30,
  priceMinor: 10000,
  resourceIds: ['b1'],
  currency: 'MXN',
  branchIds: ['branch'],
};
const barber = { id: 'b1', name: 'Luis' };
const slot = {
  resourceId: barber.id,
  resourceName: barber.name,
  startAt,
  endAt,
  slotToken: 'slot-token',
};
const appointment = {
  ...slot,
  id: 'a1',
  customerName: 'Ana',
  version: 1,
  status: 'confirmed',
  serviceId: service.id,
  serviceName: service.name,
};
const candidate = {
  ...appointment,
  totalMinor: '10000',
  currency: 'MXN',
  hasEmail: true,
  paid: false,
};
const session = {
  id: 'cash1',
  status: 'open',
  businessDate: date,
  currency: 'MXN',
  openingFloatMinor: '5000',
  expectedCashMinor: null,
  countedCashMinor: null,
  differenceMinor: null,
  version: 1,
};
const dashboard = {
  businessDate: date,
  timeZone,
  currency: 'MXN',
  role: 'owner',
  active: null,
  sessions: [],
  payments: [],
  candidates: [candidate],
  selected: null,
  selectedTicket: null,
  expectedOpenCashMinor: null,
};
const customer = {
  id: 'c1',
  fullName: 'Ana',
  email: 'ana@example.com',
  phone: '5551234567',
  preferredResourceId: 'b1',
  preferredBarber: 'Luis',
  version: 1,
};
const detail = {
  ...customer,
  appointments: [{ ...appointment, services: 'Corte', barbers: 'Luis' }],
  notes: [
    {
      id: 'n1',
      body: 'Corte corto',
      createdAt: startAt,
      purpose: 'service_preference',
      visibility: 'manager_only',
    },
  ],
  timeZone,
  nextHistoryCursor: 'a2',
};
const settings = {
  branchId: 'branch',
  profile: {
    publicEnabled: true,
    slug: 'shop',
    name: 'Barbería',
    phone: '5551234567',
    address: 'Calle',
    logoUrl: '',
    cancellationPolicy: '',
    noShowPolicy: '',
    timeZone,
    currency: 'MXN',
  },
  hours: [{ resourceId: null, dayOfWeek: 1, startTime: '09:00', endTime: '18:00' }],
  closures: [{ id: 'holiday', resourceId: null, date, reason: 'Festivo' }],
  barbers: [barber],
};

function button(name: string | RegExp) {
  return screen.getByRole('button', { name });
}
function change(label: string | RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function click(name: string | RegExp) {
  fireEvent.click(button(name));
}
function submit(name: string | RegExp) {
  const form = button(name).closest('form');
  if (!form) throw new Error('Missing form');
  fireEvent.submit(form);
}
function sent(path: string, expected: Record<string, unknown>) {
  expect(
    api.mock.calls.some(
      ([route, init]) =>
        route === path &&
        init?.body &&
        Object.entries(expected).every(
          ([key, value]) => JSON.stringify(JSON.parse(init.body)[key]) === JSON.stringify(value),
        ),
    ),
  ).toBe(true);
}
beforeEach(() => {
  api.mockReset();
  vi.stubGlobal('crypto', { randomUUID: () => '11111111-1111-4111-8111-111111111111' });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('simplified cash and commission workflows', () => {
  it('opens, charges a confirmed receipt, and closes the daily register', async () => {
    let active: typeof session | null = null;
    let paid = false;
    api.mockImplementation(async (route: string) => {
      if (route === 'mvp/cash/open') {
        active = session;
        return {};
      }
      if (route === 'mvp/cash/checkout') {
        paid = true;
        return {
          saleId: 'sale1',
          appointmentId: 'a1',
          currency: 'MXN',
          totalMinor: '10000',
          tipMinor: '1000',
          collectedMinor: '11000',
          method: 'cash',
          receiptQueued: true,
        };
      }
      if (route === 'mvp/cash/close') {
        active = { ...session, status: 'closed' };
        return {};
      }
      return {
        ...dashboard,
        active,
        candidates: paid ? [] : [candidate],
        payments: paid
          ? [{ method: 'cash', serviceMinor: '10000', tipMinor: '1000', count: 1 }]
          : [],
        sessions: active?.status === 'closed' ? [active] : [],
        expectedOpenCashMinor: active ? '16000' : null,
      };
    });
    render(<MvpCash initialAppointmentId="" />);
    await screen.findByRole('button', { name: 'Abrir caja' });
    change(/Fondo inicial/, '50');
    submit('Abrir caja');
    await screen.findByText('Caja abierta.');
    sent('mvp/cash/open', { openingFloatMinor: 5000 });
    click(/Ana · Corte/);
    change(/Propina opcional/, '10');
    fireEvent.click(screen.getByLabelText(/El cliente solicitó/));
    fireEvent.click(screen.getByLabelText(/Confirmo que el pago/));
    submit('Registrar cobro único');
    await screen.findByText('Cobro registrado.');
    expect(screen.getByText('Folio: sale1')).toBeTruthy();
    sent('mvp/cash/checkout', {
      tipMinor: 1000,
      emailReceipt: true,
      expectedTotalMinor: 10000,
      method: 'cash',
    });
    change(/Efectivo contado/, '160');
    change(/Motivo si existe/, 'Cuadre');
    submit('Cerrar caja definitivamente');
    await screen.findByText('Caja cerrada. No se puede reabrir.');
    sent('mvp/cash/close', { countedCashMinor: 16000, sessionId: 'cash1' });
  });
  it('prevents double charging and restricts reception closure', async () => {
    api.mockResolvedValue({
      ...dashboard,
      role: 'receptionist',
      active: session,
      selected: { ...candidate, paid: true },
    });
    render(<MvpCash initialAppointmentId="a1" />);
    await screen.findByText(/Ya existe una venta/);
    expect(screen.queryByRole('button', { name: /Cerrar caja definitivamente/ })).toBeNull();
    expect(screen.getByText('El dueño autoriza el cierre diario.')).toBeTruthy();
  });
  it('validates the commission rate and saves a versioned percentage', async () => {
    const view = {
      month: '2026-12',
      timeZone,
      currency: 'MXN',
      role: 'owner',
      totals: [
        {
          resourceId: 'b1',
          barber: 'Luis',
          currency: 'MXN',
          serviceMinor: '10000',
          commissionMinor: '3000',
          tipMinor: '500',
          salesCount: 1,
        },
      ],
      rates: [{ resourceId: 'b1', barber: 'Luis', rateBps: null, currency: null, version: 0 }],
    };
    api.mockResolvedValue(view);
    render(<MvpCommissions />);
    await screen.findByRole('button', { name: 'Configurar' });
    click('Configurar');
    change('Porcentaje', '101');
    submit('Guardar tasa');
    await screen.findByRole('alert');
    change('Porcentaje', '35.25');
    submit('Guardar tasa');
    await screen.findByText(/Nueva tasa guardada/);
    sent('mvp/commissions', { resourceId: 'b1', rateBps: 3525, expectedVersion: 0 });
    change('Mes', '2026-11');
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('mvp/commissions?month=2026-11', expect.anything()),
    );
  });
  it('shows personal commissions without configuration', async () => {
    api.mockResolvedValue({
      month: '2026-12',
      timeZone,
      currency: 'MXN',
      role: 'barber',
      totals: [],
      rates: [],
    });
    render(<MvpCommissions />);
    await screen.findByText('Mis comisiones');
    expect(screen.queryByText('Tasa por barbero')).toBeNull();
    expect(screen.getByText(/No hay comisiones/)).toBeTruthy();
  });
});

describe('other MVP workflows', () => {
  it('creates and deactivates staff from the unique branch', async () => {
    api.mockImplementation(async (route: string) => {
      if (route === 'iam/me') return { role: 'owner' };
      if (route === 'branches') return [{ id: 'branch', name: 'Barbería' }];
      return {
        staff: [
          {
            userId: 'b1',
            displayName: 'Luis',
            email: 'luis@example.com',
            roleCode: 'barber',
            active: true,
          },
          {
            userId: 'o1',
            displayName: 'Dueño',
            email: 'owner@example.com',
            roleCode: 'owner',
            active: true,
          },
        ],
      };
    });
    render(<MvpStaffPanel />);
    await screen.findByText('Luis');
    change('Nombre', 'Pedro');
    change('Correo', 'pedro@example.com');
    change('Contraseña', 'Example-password-123');
    change('Rol', 'receptionist');
    submit('Crear empleado');
    await waitFor(() => sent('staff', { branchId: 'branch', roleCode: 'receptionist' }));
    await waitFor(() => expect(button('Desactivar')).toHaveProperty('disabled', false));
    click('Desactivar');
    await waitFor(() => sent('staff', { userId: 'b1', active: false }));
  });
  it('rejects a different role in the barber agenda and shows assigned appointments', async () => {
    api.mockResolvedValueOnce({ role: 'owner' });
    const first = render(<MvpBarberAgenda />);
    await screen.findByRole('alert');
    first.unmount();
    api.mockImplementation(async (route: string) =>
      route === 'iam/me' ? { role: 'barber' } : { appointments: [appointment] },
    );
    render(<MvpBarberAgenda />);
    await screen.findByText('Ana');
    click('Actualizar agenda');
    await screen.findByText('Ana');
  });
  it('searches, edits, adds customer notes and navigates history', async () => {
    api.mockImplementation(async (route: string) => {
      if (route === 'mvp/customers/search') return { items: [customer], nextCursor: 'c2' };
      if (route === 'mvp/customers/barbers') return [barber];
      return detail;
    });
    render(<MvpCustomers />);
    await screen.findByRole('button', { name: /Ana/ });
    change('Nombre, correo o teléfono', 'Ana');
    submit('Buscar');
    await screen.findByRole('button', { name: 'Ver todos' });
    click('Siguiente página');
    await waitFor(() => sent('mvp/customers/search', { after: 'c2' }));
    await waitFor(() => expect(button('Ver todos')).toHaveProperty('disabled', false));
    click('Ver todos');
    await waitFor(() => expect(button(/Ana/)).toHaveProperty('disabled', false));
    click(/Ana/);
    await screen.findByRole('heading', { name: 'Ana' });
    expect(screen.getByText('Corte corto')).toBeTruthy();
    click('Citas anteriores');
    await waitFor(() => expect(api).toHaveBeenCalledWith('mvp/customers/c1?before=a2'));
    await waitFor(() => expect(button('Editar ficha')).toHaveProperty('disabled', false));
    click('Editar ficha');
    change('Nombre completo', 'Ana María');
    change('Teléfono', '5559876543');
    change('Correo', 'new@example.com');
    change('Barbero preferido', '');
    submit('Guardar');
    await screen.findByText('Ficha guardada.');
    sent('mvp/customers/c1', {
      fullName: 'Ana María',
      preferredResourceId: null,
      expectedVersion: 1,
    });
    change('Nota', 'Preferencia');
    change('Finalidad', 'operational');
    change('Visibilidad', 'manager_only');
    submit('Agregar nota');
    await screen.findByText('Nota registrada.');
    sent('mvp/customers/c1/notes', { body: 'Preferencia', visibility: 'manager_only' });
    click('Nuevo cliente');
    change('Nombre completo', 'Nueva');
    change('Correo', 'new@example.com');
    submit('Guardar');
    await screen.findByText('Ficha guardada.');
    sent('mvp/customers', { fullName: 'Nueva' });
  });
  it('saves shop profile, weekly hours, closures and service assignments', async () => {
    api.mockImplementation(async (route: string, init?: RequestInit) => {
      if (init?.method === 'PUT') return {};
      if (route === 'iam/me') return { role: 'owner' };
      if (route === 'mvp/settings') return settings;
      return { services: [service] };
    });
    render(<MvpShopSettings />);
    await screen.findByRole('heading', { name: 'Datos del negocio' });
    submit('Guardar datos');
    await screen.findByText('Cambios guardados.');
    sent('mvp/settings', { action: 'profile', name: 'Barbería' });
    click('Desactivar reservas públicas');
    await screen.findByText('Cambios guardados.');
    sent('mvp/settings', { action: 'public_booking', enabled: false });
    change('Horario de', 'b1');
    click('Agregar intervalo');
    change('Día', '2');
    change('Entrada', '10:00');
    change('Salida', '17:00');
    click('Guardar horario');
    await screen.findByText('Cambios guardados.');
    sent('mvp/settings', {
      action: 'hours',
      resourceId: 'b1',
      hours: [{ dayOfWeek: 2, startTime: '10:00', endTime: '17:00' }],
    });
    change('Fecha', date);
    change('Motivo', 'Descanso');
    submit('Añadir día cerrado');
    await screen.findByText('Cambios guardados.');
    sent('mvp/settings', { action: 'closure', resourceId: 'b1', reason: 'Descanso' });
    change('Servicio', 's1');
    change(/Precio/, '125.50');
    submit('Guardar servicio');
    await screen.findByText('Cambios guardados.');
    sent('mvp/catalog', { id: 's1', priceMinor: 12550, resourceIds: ['b1'] });
  });
  it('creates, moves, changes state and cancels appointments in the calendar', async () => {
    api.mockImplementation(async (route: string) => {
      if (route.startsWith('mvp/agenda?'))
        return {
          branchId: 'branch',
          timeZone,
          date,
          role: 'owner',
          appointments: [
            appointment,
            { ...appointment, id: 'a2', customerName: 'Beto', status: 'completed' },
          ],
          services: [service],
        };
      if (route.startsWith('availability?')) return [slot];
      return {};
    });
    render(<MvpAgenda expectedRole="owner" />);
    await screen.findByText(/Ana/);
    expect(screen.getByRole('link', { name: /cobrar cita/ }).getAttribute('href')).toContain(
      'appointmentId=a2',
    );
    change('Vista', '7');
    await waitFor(() => expect(button('Nueva cita')).toHaveProperty('disabled', false));
    click('Siguiente');
    await waitFor(() => expect(button('Nueva cita')).toHaveProperty('disabled', false));
    click('Anterior');
    await waitFor(() => expect(button('Nueva cita')).toHaveProperty('disabled', false));
    click('Nueva cita');
    change('Servicio', 's1');
    submit('Buscar horarios');
    fireEvent.click(await screen.findByRole('radio'));
    change('Nombre del cliente', 'Nueva');
    change('Teléfono', '5551234567');
    change('Correo', 'new@example.com');
    fireEvent.click(screen.getByLabelText(/Enviar correo/));
    submit('Guardar cita');
    await screen.findByText('Cita actualizada.');
    sent('appointments', { customerName: 'Nueva', notifyEmail: true });
    click('Reprogramar');
    submit('Buscar horarios');
    fireEvent.click(await screen.findByRole('radio'));
    submit('Guardar cita');
    await screen.findByText('Cita actualizada.');
    sent('appointments/a1/reschedule', { expectedVersion: 1 });
    click('Llegó');
    await screen.findByText('Cita actualizada.');
    sent('appointments/a1/status', { status: 'checked_in' });
    click('Cancelar cita');
    change('Motivo', 'Solicitado');
    submit('Confirmar cancelación');
    await screen.findByText('Cita actualizada.');
    sent('appointments/a1/cancel', { reason: 'Solicitado' });
  });
  it('books a public appointment with no account', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { slots: [slot] } })))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: { id: 'public1', status: 'confirmed', startAt, endAt } }),
        ),
      );
    vi.stubGlobal('fetch', fetcher);
    render(
      <MvpPublicBooking
        slug="shop"
        name="Barbería"
        policy="Política"
        timeZone={timeZone}
        services={[service]}
      />,
    );
    change('Servicio', 's1');
    change('Fecha', date);
    submit('Consultar horarios');
    await screen.findByText('2. Barbero y hora');
    change('Barbero', 'b1');
    fireEvent.click(screen.getByRole('radio'));
    change('Nombre', 'Ana');
    change('Teléfono', '5551234567');
    change('Correo', 'ana@example.com');
    submit('Confirmar reserva');
    await screen.findByText('¡Cita confirmada!');
    expect(fetcher.mock.calls[1]?.[1]?.method).toBe('POST');
    expect(JSON.parse(fetcher.mock.calls[1]?.[1]?.body)).toMatchObject({
      slotToken: 'slot-token',
      notifyEmail: true,
    });
  });
});

describe('MVP failure states', () => {
  it('displays authorization and loading failures without exposing controls', async () => {
    api.mockRejectedValue(new Error('Sin permiso'));
    for (const view of [
      <MvpCash key="cash" initialAppointmentId="" />,
      <MvpCommissions key="commissions" />,
      <MvpCustomers key="customers" />,
      <MvpShopSettings key="settings" />,
      <MvpStaffPanel key="staff" />,
      <MvpAgenda key="agenda" expectedRole="owner" />,
    ]) {
      const result = render(view);
      expect((await screen.findByRole('alert')).textContent).toContain('Sin permiso');
      result.unmount();
    }
  });
  it('handles invalid opening amount and a rejected operation', async () => {
    api.mockImplementation(async (route: string) => {
      if (route === 'mvp/cash/open') throw new Error('Caja existe');
      return dashboard;
    });
    render(<MvpCash initialAppointmentId="" />);
    await screen.findByRole('button', { name: 'Abrir caja' });
    change(/Fondo inicial/, 'bad');
    submit('Abrir caja');
    expect((await screen.findByRole('alert')).textContent).toContain('importe válido');
    change(/Fondo inicial/, '0');
    submit('Abrir caja');
    expect((await screen.findByRole('alert')).textContent).toContain('Caja existe');
  });
  it('handles an empty public calendar and an unavailable slot', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { slots: [] } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { slots: [slot] } })))
      .mockResolvedValueOnce(new Response('{}', { status: 409 }));
    vi.stubGlobal('fetch', fetcher);
    render(
      <MvpPublicBooking
        slug="shop"
        name="Barbería"
        policy="Política"
        timeZone={timeZone}
        services={[service]}
      />,
    );
    change('Servicio', 's1');
    change('Fecha', date);
    submit('Consultar horarios');
    await screen.findByText('No hay horarios para esta fecha.');
    submit('Consultar horarios');
    fireEvent.click(await screen.findByRole('radio'));
    change('Nombre', 'Ana');
    change('Teléfono', '5551234567');
    change('Correo', 'ana@example.com');
    submit('Confirmar reserva');
    expect((await screen.findByRole('alert')).textContent).toContain(
      'El horario ya no está disponible',
    );
    expect(screen.queryByRole('button', { name: 'Confirmar reserva' })).toBeNull();
  });
});

describe('cash safety edge cases', () => {
  it('rejects a stale daily session and unavailable email receipt', async () => {
    api.mockResolvedValue({
      ...dashboard,
      active: { ...session, businessDate: '2026-12-11' },
      selected: { ...candidate, hasEmail: false },
    });
    render(<MvpCash initialAppointmentId="a1" />);
    await screen.findByText(/Cierra la sesión del día anterior/);
    expect(screen.getByLabelText(/El cliente solicitó/)).toHaveProperty('disabled', true);
    expect(button('Registrar cobro único')).toHaveProperty('disabled', true);
    change('Método', 'transfer');
    change(/Propina opcional/, 'invalid');
    expect(screen.queryByText(/Total a registrar/)).toBeNull();
  });
  it('prevents collection in a different currency and a zero-valued service', async () => {
    api.mockResolvedValue({
      ...dashboard,
      active: session,
      selected: { ...candidate, currency: 'USD' },
    });
    const result = render(<MvpCash initialAppointmentId="a1" />);
    await screen.findByRole('button', { name: 'Registrar cobro único' });
    expect(button('Registrar cobro único')).toHaveProperty('disabled', true);
    result.unmount();
    api.mockResolvedValue({
      ...dashboard,
      active: session,
      selected: { ...candidate, totalMinor: '0' },
    });
    render(<MvpCash initialAppointmentId="a1" />);
    await screen.findByRole('button', { name: 'Registrar cobro único' });
    expect(button('Registrar cobro único')).toHaveProperty('disabled', true);
  });
});

describe('optional customer fields and failure paths', () => {
  it('shows missing customer data and empty history without exposing other records', async () => {
    const minimal = {
      ...customer,
      email: null,
      phone: null,
      preferredResourceId: null,
      preferredBarber: null,
    };
    api.mockImplementation(async (route: string) => {
      if (route === 'mvp/customers/search') return { items: [minimal], nextCursor: null };
      if (route === 'mvp/customers/barbers') return [];
      return {
        ...detail,
        ...minimal,
        appointments: [],
        notes: [],
        nextHistoryCursor: null,
      };
    });
    render(<MvpCustomers />);
    await screen.findByRole('button', { name: /Ana/ });
    expect(screen.getByText(/Sin teléfono/)).toBeTruthy();
    expect(screen.getByText(/Sin barbero preferido/)).toBeTruthy();
    click(/Ana/);
    await screen.findByText('No hay citas registradas.');
    expect(screen.getByText('Sin notas.')).toBeTruthy();
    expect(screen.getAllByText('No registrado')).toHaveLength(2);
    click('Editar ficha');
    expect(button('Guardar')).toHaveProperty('disabled', true);
    click('Cancelar');
    expect(screen.getByText('No hay citas registradas.')).toBeTruthy();
  });
  it('reports public availability errors instead of allowing an invalid reservation', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockResolvedValueOnce(
        new Response('{"error":{"message":"Temporarily closed"}}', { status: 403 }),
      );
    vi.stubGlobal('fetch', fetcher);
    render(
      <MvpPublicBooking
        slug="shop"
        name="Barbería"
        policy="Política"
        timeZone={timeZone}
        services={[service]}
      />,
    );
    change('Servicio', 's1');
    change('Fecha', date);
    submit('Consultar horarios');
    await screen.findByText('No hay disponibilidad.');
    submit('Consultar horarios');
    await screen.findByText('Temporarily closed');
    expect(screen.queryByRole('button', { name: 'Confirmar reserva' })).toBeNull();
  });
  it('refuses inappropriate calendar roles and empty availability', async () => {
    api.mockResolvedValueOnce({ role: 'barber' });
    const result = render(<MvpAgenda expectedRole="owner" />);
    await screen.findByText('No tienes permiso para esta agenda.');
    result.unmount();
    api.mockImplementation(async (route: string) => {
      if (route.startsWith('availability?')) return [];
      return {
        branchId: 'branch',
        timeZone,
        date,
        role: 'owner',
        appointments: [],
        services: [service],
      };
    });
    render(<MvpAgenda expectedRole="owner" />);
    await screen.findByRole('button', { name: 'Nueva cita' });
    click('Nueva cita');
    change('Servicio', 's1');
    submit('Buscar horarios');
    await screen.findByText('No hay horarios disponibles.');
    click('Cerrar formulario');
    expect(screen.queryByRole('button', { name: 'Guardar cita' })).toBeNull();
  });
});

describe('commission visibility and optional values', () => {
  it('renders an existing rate, allows cancellation, and reports save rejection', async () => {
    api.mockImplementation(async (route: string, init?: RequestInit) => {
      if (init?.method === 'PUT') throw new Error('Version conflict');
      return {
        month: '2026-12',
        timeZone,
        currency: 'MXN',
        role: 'owner',
        totals: [],
        rates: [{ resourceId: 'b1', barber: 'Luis', rateBps: 5000, currency: 'MXN', version: 1 }],
      };
    });
    render(<MvpCommissions />);
    await screen.findByRole('button', { name: 'Configurar' });
    click('Configurar');
    expect(screen.getByLabelText('Porcentaje')).toHaveProperty('value', '50.00');
    click('Cancelar');
    expect(screen.queryByRole('button', { name: 'Guardar tasa' })).toBeNull();
    click('Configurar');
    change('Porcentaje', '0');
    submit('Guardar tasa');
    await screen.findByText('Version conflict');
    sent('mvp/commissions', { rateBps: 0, expectedVersion: 1 });
  });
});

describe('MVP-08 reporting screen', () => {
  const row = {
    id: 'cash',
    name: 'Cash',
    salesCount: 1,
    serviceMinor: '10001',
    tipMinor: '500',
    commissionMinor: '3333',
    collectedMinor: '10501',
  };
  const report = {
    period: 'day',
    date,
    localStart: date,
    localEndExclusive: '2026-12-13',
    periodStartUtc: '2026-12-12T08:00:00Z',
    periodEndUtc: '2026-12-13T08:00:00Z',
    asOfUtc: startAt,
    timeZone,
    status: 'snapshot',
    reconciled: true,
    appointments: {
      total: 2,
      completed: 1,
      clientsAttended: 1,
      completedWithoutClient: 0,
      statuses: [
        { status: 'completed', count: 1 },
        { status: 'confirmed', count: 1 },
      ],
      daily: [{ date, count: 2 }],
    },
    financial: [
      {
        ...row,
        currency: 'MXN',
        methods: [row, { ...row, id: 'transfer', name: 'Transfer' }],
        services: [{ ...row, id: 'cut', name: 'Corte' }],
        barbers: [{ ...row, id: 'b1', name: 'Luis' }],
      },
      {
        ...row,
        currency: 'USD',
        methods: [{ ...row, id: 'card_tokenized', name: 'Card' }],
        services: [{ ...row, id: 'beard', name: 'Barba' }],
        barbers: [{ ...row, id: 'b2', name: 'Ana' }],
      },
    ],
  };
  it('renders each currency separately, date filters, all three groupings and reconciliation', async () => {
    api.mockResolvedValue(report);
    render(<MvpReports />);
    await screen.findByText('Ventas y comisiones — MXN');
    expect(screen.getByText('Ventas y comisiones — USD')).toBeTruthy();
    expect(screen.getByRole('rowheader', { name: 'Efectivo' })).toBeTruthy();
    expect(screen.getByRole('rowheader', { name: 'Tarjeta externa' })).toBeTruthy();
    expect(screen.getByRole('rowheader', { name: 'Transferencia' })).toBeTruthy();
    expect(screen.getByRole('rowheader', { name: 'Corte' })).toBeTruthy();
    expect(screen.getByRole('rowheader', { name: 'Luis' })).toBeTruthy();
    expect(screen.getByText(/Integridad verificada/)).toBeTruthy();
    change('Periodo', 'week');
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith('mvp/reports?period=week', expect.anything()),
    );
    change('Fecha', '2026-12-10');
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        'mvp/reports?period=week&date=2026-12-10',
        expect.anything(),
      ),
    );
    await waitFor(() => expect(button('Actualizar')).toHaveProperty('disabled', false));
    click('Actualizar');
    await screen.findByText('Ventas y comisiones — MXN');
  });
  it('shows a genuine empty period and suppresses stale totals after a rejected refresh', async () => {
    api.mockResolvedValueOnce({
      ...report,
      appointments: {
        total: 0,
        completed: 0,
        clientsAttended: 0,
        completedWithoutClient: 0,
        statuses: [],
        daily: [],
      },
      financial: [],
    });
    api.mockRejectedValueOnce(new Error('Registros sin conciliar'));
    render(<MvpReports />);
    await screen.findByText('No hay cobros MVP registrados.');
    expect(screen.getByText('Sin citas registradas para este periodo.')).toBeTruthy();
    click('Actualizar');
    await screen.findByRole('alert');
    expect(screen.getByText('Registros sin conciliar')).toBeTruthy();
    expect(screen.queryByText('No hay cobros MVP registrados.')).toBeNull();
  });
});

describe('MVP role-specific mobile navigation', () => {
  it.each([
    ['owner', ['Agenda', 'Clientes', 'Caja', 'Comisiones', 'Reportes', 'Equipo', 'Configuración']],
    ['receptionist', ['Agenda', 'Clientes', 'Caja']],
    ['barber', ['Mi agenda', 'Mis comisiones']],
  ] as const)('shows only the effective %s workspace links', async (role, labels) => {
    api.mockResolvedValue({
      role,
      branchId: 'branch',
      date,
      timeZone,
      appointments: [],
      services: [],
    });
    render(<MvpAgenda expectedRole={role} />);
    const nav = await screen.findByRole('navigation', { name: 'Estación de trabajo' });
    expect(Array.from(nav.querySelectorAll('a')).map((link) => link.textContent)).toEqual(labels);
    expect(screen.getByRole('button', { name: 'Cerrar sesión' })).toBeTruthy();
    api.mockRejectedValueOnce(new Error('offline'));
    click('Cerrar sesión');
    await screen.findByText(
      'No se pudo finalizar la sesión. Verifica la conexión e inténtalo de nuevo.',
    );
    expect(api).toHaveBeenCalledWith('iam/logout', { method: 'POST' });
  });
});
