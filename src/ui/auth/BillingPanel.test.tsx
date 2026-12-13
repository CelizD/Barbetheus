/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BillingPanel } from './BillingPanel';
import { saveActiveSession } from './session-store';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const sub = (over: Record<string, unknown> = {}) => ({
  data: {
    planCode: 'starter',
    status: 'trialing',
    effectiveStatus: 'trialing',
    cancelAtPeriodEnd: false,
    hasProviderSubscription: false,
    maxBranches: 1,
    maxStaff: 5,
    currentPeriodEnd: '2030-01-15T00:00:00.000Z',
    retentionUntil: null,
    usage: { activeBranches: 1, activeStaff: 2 },
    overLimit: { branches: false, staff: false },
    ...over,
  },
});

describe('BillingPanel', () => {
  beforeEach(() => {
    saveActiveSession({ tenantId: 't-1', bearerToken: 'tok-123456789012345678' });
  });

  it('shows the trial, usage and starts checkout, redirecting only to https URLs', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(sub()))
      .mockResolvedValueOnce(
        json({ data: { url: 'https://checkout.stripe.com/c/pay/cs_1' } }, 201),
      );
    const navigate = vi.fn();
    render(<BillingPanel initialLocale="es" navigate={navigate} />);

    expect(await screen.findByText('Prueba gratuita')).toBeInTheDocument();
    expect(screen.getByText(/Sucursales: 1 \/ 1/)).toBeInTheDocument();

    const growth = screen.getByTestId('plan-growth');
    fireEvent.click(within(growth).getByRole('button', { name: 'Elegir este plan' }));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_1'),
    );
    expect(JSON.parse(String(fetchSpy.mock.calls[1]![1]!.body))).toEqual({ planCode: 'growth' });
  });

  it('shows the persisted checkout and resumes only that plan without creating new payments', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        json(
          sub({
            pendingCheckout: {
              planCode: 'growth',
              expiresAt: new Date(Date.now() + 3600000).toISOString(),
            },
          }),
        ),
      )
      .mockResolvedValueOnce(
        json({ data: { url: 'https://checkout.stripe.com/c/pay/current' } }, 201),
      );
    const navigate = vi.fn();
    render(<BillingPanel navigate={navigate} />);
    expect(await screen.findByText('Pago por confirmar · GROWTH')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Elegir este plan' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continuar / verificar pago' }));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/current'),
    );
    expect(JSON.parse(String(fetchSpy.mock.calls[1]![1]!.body))).toEqual({ planCode: 'growth' });
  });
  it('refuses a non-https redirect from the server', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(sub()))
      .mockResolvedValueOnce(json({ data: { url: 'javascript:alert(1)' } }, 201));
    const navigate = vi.fn();
    render(<BillingPanel initialLocale="es" navigate={navigate} />);
    await screen.findByText('Prueba gratuita');
    fireEvent.click(
      within(screen.getByTestId('plan-growth')).getByRole('button', { name: 'Elegir este plan' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo completar');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('explains suspension (data preserved) and past-due, and points to security on reauth', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        json(
          sub({
            status: 'suspended',
            effectiveStatus: 'suspended',
            retentionUntil: '2030-04-01T00:00:00.000Z',
          }),
        ),
      )
      .mockResolvedValueOnce(json({ error: { code: 'REAUTH_REQUIRED' } }, 403));
    render(<BillingPanel initialLocale="en" navigate={vi.fn()} />);
    expect(await screen.findByText('Suspended')).toBeInTheDocument();
    expect(screen.getByText(/view and export your data/)).toBeInTheDocument();
    expect(screen.getByText(/Your data is kept until/)).toBeInTheDocument();

    fireEvent.click(
      within(screen.getByTestId('plan-growth')).getByRole('button', { name: 'Choose this plan' }),
    );
    expect(await screen.findByText(/requires MFA/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to account security' })).toHaveAttribute(
      'href',
      '/security',
    );
  });

  it('billed tenants get the portal (no self-service plan buttons); past_due shows a warning', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        json(
          sub({
            planCode: 'growth',
            status: 'past_due',
            effectiveStatus: 'past_due',
            hasProviderSubscription: true,
          }),
        ),
      )
      .mockResolvedValueOnce(
        json({ data: { url: 'https://billing.stripe.com/p/session/x' } }, 201),
      );
    const navigate = vi.fn();
    render(<BillingPanel initialLocale="es" navigate={navigate} />);
    expect(await screen.findByText('Pago pendiente')).toBeInTheDocument();
    expect(screen.getByText(/No pudimos cobrar/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Elegir este plan' })).not.toBeInTheDocument();
    expect(screen.queryByText('Cancelar suscripción')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Administrar pago y facturas' }));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith('https://billing.stripe.com/p/session/x'),
    );
  });

  it('cancels a non-billed subscription only after explicit confirmation', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(sub()))
      .mockResolvedValueOnce(
        json(
          sub({
            status: 'canceled',
            effectiveStatus: 'canceled',
            retentionUntil: '2030-04-01T00:00:00.000Z',
          }),
        ),
      );
    render(<BillingPanel initialLocale="es" navigate={vi.fn()} />);
    await screen.findByText('Prueba gratuita');
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar suscripción' }));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar cancelación' }));
    expect(await screen.findByText('Suscripción cancelada.')).toBeInTheDocument();
    expect(JSON.parse(String(fetchSpy.mock.calls[1]![1]!.body))).toMatchObject({
      status: 'canceled',
    });
  });

  it('handles a failed subscription read without displaying an invented plan, then retries', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        json({ error: { code: 'MFA_REQUIRED', requestId: 'request-example' } }, 403),
      )
      .mockResolvedValueOnce(json(sub()));
    render(<BillingPanel initialLocale="es" navigate={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Verifica el segundo factor');
    expect(screen.getByRole('link', { name: 'Ir a seguridad de la cuenta' })).toHaveAttribute(
      'href',
      '/security',
    );
    expect(screen.queryByTestId('plan-starter')).not.toBeInTheDocument();
    expect(screen.queryByText('Cargando suscripción…')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Prueba gratuita')).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('explains a forbidden read without claiming a payment or MFA failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      json({ error: { code: 'FORBIDDEN' } }, 403),
    );
    render(<BillingPanel initialLocale="es" navigate={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('no tiene permiso');
    expect(
      screen.queryByRole('link', { name: 'Ir a seguridad de la cuenta' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId('plan-starter')).not.toBeInTheDocument();
  });

  it('asks to sign in without a session', async () => {
    window.sessionStorage.clear();
    render(<BillingPanel initialLocale="es" navigate={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('No hay una sesión activa');
  });
});
