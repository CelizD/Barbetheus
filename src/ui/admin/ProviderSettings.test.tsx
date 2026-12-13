import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderSettings } from './ProviderSettings';
import type { ConnectStatus } from '@/modules/booking/application/stripe-connect-service';
const session = { tenantId: 'test-tenant' };
const ok = (data: unknown) => new Response(JSON.stringify({ data }));
const fail = (code: string) => new Response(JSON.stringify({ error: { code } }), { status: 403 });
const status: ConnectStatus = {
  state: 'not_linked',
  country: null,
  livemode: null,
  chargesEnabled: false,
  payoutsEnabled: false,
  onlineDepositsEnabled: false,
};
afterEach(cleanup);
describe('Owner provider settings', () => {
  it('does not fabricate status and can refresh real provider results', async () => {
    let working = false;
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      if (!working) return fail('MFA_REQUIRED');
      return String(input).endsWith('stripe-connect')
        ? ok({
            ...status,
            state: 'ready',
            country: 'MX',
            livemode: false,
            chargesEnabled: true,
            payoutsEnabled: true,
          })
        : ok({ configured: false, enabled: false });
    });
    render(<ProviderSettings session={session} locale="es" fetchImpl={fetchImpl} />);
    expect(await screen.findByText('No se pudo consultar Stripe.')).toBeInTheDocument();
    expect(screen.getByText('No se pudo consultar WhatsApp.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Confirmar identidad' })).toHaveAttribute(
      'href',
      '/security',
    );
    working = true;
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar estado' }));
    expect(await screen.findByText('Cuenta verificada por Stripe')).toBeInTheDocument();
    expect(screen.getByText(/Entorno de pruebas/)).toBeInTheDocument();
    expect(screen.getByText(/permanece cerrada/)).toBeInTheDocument();
    expect(screen.getByText('Proveedor no habilitado')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Habilitar avisos' })).not.toBeInTheDocument();
  });
  it('uses country and authenticated write; never redirects to an untrusted host', async () => {
    let response = fail('REAUTH_REQUIRED');
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      if (init?.method === 'POST') return response.clone();
      return String(input).endsWith('stripe-connect')
        ? ok(status)
        : ok({ configured: false, enabled: false });
    });
    render(<ProviderSettings session={session} locale="en" fetchImpl={fetchImpl} />);
    await screen.findByText('No linked account');
    fireEvent.change(screen.getByLabelText('Account country'), { target: { value: 'US' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set up my Stripe account' }));
    expect(await screen.findByText(/Could not start onboarding/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Confirm identity' })).toBeInTheDocument();
    expect(fetchImpl.mock.calls.at(-1)?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ country: 'US' }),
    });
    response = ok({ url: 'https://connect.stripe.com.evil.example/test' });
    fireEvent.click(screen.getByRole('button', { name: 'Set up my Stripe account' }));
    await screen.findByText(/Could not start onboarding/);
    expect(screen.queryByRole('link', { name: 'Confirm identity' })).not.toBeInTheDocument();
  });
  it('updates WhatsApp from actual write response, handles errors, and retains existing country', async () => {
    let error = false;
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') {
        if (error) return fail('MFA_REQUIRED');
        const body = JSON.parse(String(init.body));
        return ok({ configured: true, enabled: body.enabled });
      }
      return String(input).endsWith('stripe-connect')
        ? ok({ ...status, state: 'onboarding', country: 'US', livemode: true })
        : ok({ configured: true, enabled: false });
    });
    render(<ProviderSettings session={session} locale="es" fetchImpl={fetchImpl} />);
    await screen.findByText('Alta pendiente');
    expect(screen.getByLabelText('País de la cuenta')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Habilitar avisos' }));
    await screen.findByText('Avisos habilitados');
    error = true;
    fireEvent.click(screen.getByRole('button', { name: 'Desactivar avisos' }));
    await screen.findByText('No se guardó la configuración.');
    expect(screen.getByText('Avisos habilitados')).toBeInTheDocument();
    error = false;
    fireEvent.click(screen.getByRole('button', { name: 'Desactivar avisos' }));
    await screen.findByText('Avisos desactivados');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Habilitar avisos' })).toBeEnabled(),
    );
  });
});
