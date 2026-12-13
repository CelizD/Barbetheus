import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VerifiedCustomerPortal, CustomerCheckin } from './VerifiedCustomerPortal';
import type { PublicPortalCatalog } from '@/modules/core';

const success = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
const error = (status: number, code = 'ERROR') =>
  new Response(JSON.stringify({ error: { code } }), { status });
const appointment = {
  id: 'appointment',
  folio: 'AABBCCDD',
  branch: 'Centro',
  timeZone: 'America/Tijuana',
  services: ['Corte'],
  status: 'confirmed',
  startAt: '2030-01-01T15:00:00Z',
  endAt: '2030-01-01T15:30:00Z',
  canCancel: true,
  canCheckIn: true,
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});
describe('Verified customer portal', () => {
  it('requires verification; handles email, rate limit and service unavailable without simulated success', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(error(401))
      .mockResolvedValueOnce(error(503))
      .mockResolvedValueOnce(error(429))
      .mockResolvedValueOnce(success({ accepted: true }));
    render(<VerifiedCustomerPortal slug="shop" name="Barbería" />);
    const create = screen.getByRole('button', { name: 'Crear cuenta o recuperar contraseña' });
    await waitFor(() => expect(create).not.toBeDisabled());
    fireEvent.click(create);
    const submit = screen.getByRole('button', { name: 'Enviar código de acceso' });
    fireEvent.change(screen.getByLabelText('Correo electrónico'), {
      target: { value: 'customer@example.test' },
    });
    fireEvent.click(submit);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'servicio de correo no está disponible',
    );
    fireEvent.click(submit);
    expect(await screen.findByRole('alert')).toHaveTextContent('Demasiados intentos');
    fireEvent.click(submit);
    expect(await screen.findByText(/código caduca en 15 minutos/)).toBeInTheDocument();
    expect(screen.queryByText('Corte')).not.toBeInTheDocument();
  });
  it('verifies email and password and renders server appointments, check-in and cancellation; then logout', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(error(401))
      .mockResolvedValueOnce(success({ accepted: true }))
      .mockResolvedValueOnce(success({ verified: true }))
      .mockResolvedValueOnce(success([appointment]))
      .mockResolvedValueOnce(success({ token: 'a'.repeat(43) }))
      .mockResolvedValueOnce(success({ status: 'cancelled' }))
      .mockResolvedValueOnce(
        success([{ ...appointment, status: 'cancelled', canCancel: false, canCheckIn: false }]),
      )
      .mockResolvedValueOnce(success({ signedOut: true }));
    render(<VerifiedCustomerPortal slug="shop" name="Barbería" />);
    const create = screen.getByRole('button', { name: 'Crear cuenta o recuperar contraseña' });
    await waitFor(() => expect(create).not.toBeDisabled());
    fireEvent.click(create);
    fireEvent.change(screen.getByLabelText('Correo electrónico'), {
      target: { value: 'customer@example.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar código de acceso' }));
    expect(await screen.findByText('Verifica tu correo')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Código de verificación'), {
      target: { value: 'a'.repeat(43) },
    });
    fireEvent.change(screen.getByLabelText('Contraseña'), {
      target: { value: 'SyntheticPassword!' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verificar y guardar contraseña' }));
    expect(await screen.findByText('Corte')).toBeInTheDocument();
    expect(fetchMock.mock.calls[2]?.[1]?.body).toContain('verify');
    fireEvent.click(screen.getByRole('button', { name: 'Generar código de llegada' }));
    expect(await screen.findByText('a'.repeat(43))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar código' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar cita' }));
    fireEvent.click(screen.getByRole('button', { name: 'Conservar cita' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar cita' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sí, cancelar cita' }));
    expect(await screen.findByText('Cancelada')).toBeInTheDocument();
    expect(await screen.findByText('Cita cancelada.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    expect(await screen.findByText('Accede con tu correo')).toBeInTheDocument();
  });
  it('rejects an invalid password, supports login and clears expired sessions', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(error(401))
      .mockResolvedValueOnce(error(401))
      .mockResolvedValueOnce(success({ verified: true }))
      .mockResolvedValueOnce(success([]))
      .mockResolvedValueOnce(error(401));
    render(<VerifiedCustomerPortal slug="shop" name="Barbería" />);
    const login = screen.getByRole('button', { name: 'Iniciar sesión' });
    await waitFor(() => expect(login).not.toBeDisabled());
    fireEvent.change(screen.getByLabelText('Correo electrónico'), {
      target: { value: 'customer@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Contraseña'), {
      target: { value: 'SyntheticPassword!' },
    });
    fireEvent.click(login);
    expect(await screen.findByRole('alert')).toHaveTextContent('Correo o contraseña incorrectos');
    fireEvent.click(login);
    expect(await screen.findByText(/No hay citas asociadas/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar citas' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Tu sesión caducó');
  });
  it('kiosk submits actual branch and code and only displays server-confirmed arrival', async () => {
    const catalog: PublicPortalCatalog = {
      tenantSlug: 'shop',
      branding: {
        displayName: 'Tienda',
        tagline: '',
        accentHex: '#000000',
        logoUrl: null,
        bookingPolicyText: '',
      },
      branches: [
        { id: 'b1', code: 'main', name: 'Centro', timeZone: 'America/Tijuana', currency: 'MXN' },
        { id: 'b2', code: 'other', name: 'Norte', timeZone: 'America/Tijuana', currency: 'MXN' },
      ],
      services: [],
    };
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(error(401))
      .mockResolvedValueOnce(success({ folio: 'AABBCCDD' }));
    render(<CustomerCheckin catalog={catalog} />);
    fireEvent.change(screen.getByLabelText('Sucursal'), { target: { value: 'b2' } });
    fireEvent.change(screen.getByLabelText('Código de llegada'), {
      target: { value: 'a'.repeat(43) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar llegada' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Código inválido');
    expect(fetchMock.mock.calls[0]?.[1]?.body).toContain('b2');
    fireEvent.click(screen.getByRole('button', { name: 'Registrar llegada' }));
    expect(await screen.findByText(/Llegada registrada. Folio AABBCCDD/)).toBeInTheDocument();
    expect(screen.getByLabelText('Código de llegada')).toHaveValue('');
  });
});

it('collects one private review only for an eligible completed appointment', async () => {
  const visit = {
    ...appointment,
    status: 'completed',
    canCancel: false,
    canCheckIn: false,
    canReview: true,
  };
  const fetcher = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(success([visit]))
    .mockResolvedValueOnce(success({ saved: true }))
    .mockResolvedValueOnce(success([{ ...visit, canReview: false }]));
  render(<VerifiedCustomerPortal slug="shop" name="Barbería" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Calificar mi visita' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
  fireEvent.click(screen.getByRole('button', { name: 'Calificar mi visita' }));
  fireEvent.change(screen.getByLabelText('¿Cómo fue tu visita?'), { target: { value: '5' } });
  fireEvent.change(screen.getByLabelText('Comentario opcional'), {
    target: { value: 'Synthetic feedback' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar opinión' }));
  expect(await screen.findByText('Gracias por compartir tu experiencia.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Calificar mi visita' })).not.toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        action: 'review',
        appointmentId: visit.id,
        rating: 5,
        comment: 'Synthetic feedback',
      }),
    }),
  );
});
