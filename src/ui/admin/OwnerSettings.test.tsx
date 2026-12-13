import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OwnerSettings } from './OwnerSettings';

afterEach(cleanup);
const session = { tenantId: 't-1' };
const profile = {
  displayName: 'Zeus',
  slug: 'zeus',
  tagline: '',
  accentHex: '#7D6234',
  logoUrl: null,
  bookingPolicyText: 'Cancel two hours before your appointment.',
  publicEnabled: false,
};
const plan = {
  planCode: 'starter',
  effectiveStatus: 'active',
  monthlyPriceMinor: 49900,
  currency: 'MXN',
  currentPeriodEnd: '2027-02-01T00:00:00Z',
  usage: { activeBranches: 1, activeStaff: 2 },
  maxBranches: 1,
  maxStaff: 5,
};
const response = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
const providerResponse = (input: RequestInfo | URL) =>
  String(input).endsWith('/bookings/stripe-connect')
    ? response({
        state: 'not_configured',
        country: null,
        livemode: null,
        onlineDepositsEnabled: false,
      })
    : String(input).endsWith('/bookings/whatsapp')
      ? response({ configured: false, enabled: false })
      : null;
const failure = (code: string, status = 403) =>
  new Response(JSON.stringify({ error: { code } }), { status });

describe('Account settings use confirmed server data', () => {
  it('retries partial load, displays actual published status and plan in English, handles reauth and save failure', async () => {
    let profileAvailable = false;
    let saveError = 'REAUTH_REQUIRED';
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const provider = providerResponse(input);
      if (provider) return provider;
      if (String(input).endsWith('/subscriptions')) return response(plan);
      if (init?.method === 'PUT') return saveError ? failure(saveError) : response({ ok: true });
      return profileAvailable ? response(profile) : failure('SERVICE_UNAVAILABLE', 503);
    });
    const onSaved = vi.fn();
    render(<OwnerSettings session={session} locale="en" fetchImpl={fetchImpl} onSaved={onSaved} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Some settings could not be loaded');
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.queryByLabelText('Business name')).not.toBeInTheDocument();
    profileAvailable = true;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByLabelText('Business name');
    expect(screen.getByText('Portal unpublished')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Open portal/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Cancellation policy'), {
      target: { value: 'Cancel before arrival.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Confirm your identity');
    expect(onSaved).not.toHaveBeenCalled();
    saveError = 'VALIDATION_ERROR';
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Changes were not saved'),
    );
    saveError = '';
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Changes saved.');
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({ bookingPolicyText: 'Cancel before arrival.' }),
    );
  });

  it('does not invent a subscription when the billing request fails', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const provider = providerResponse(input);
      if (provider) return provider;
      if (init?.method === 'PUT') return failure('MFA_REQUIRED');
      return String(input).endsWith('/subscriptions')
        ? failure('SERVICE_UNAVAILABLE', 503)
        : response({ ...profile, publicEnabled: true });
    });
    render(<OwnerSettings session={session} locale="es" fetchImpl={fetchImpl} />);
    await screen.findByRole('alert');
    expect(screen.queryByRole('heading', { name: 'Tu suscripción' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Abrir portal/ })).toHaveAttribute(
      'href',
      '/book/zeus',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Confirma tu identidad'),
    );
  });

  it('shows a suspended plan with the real status instead of active', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(
        async (input, init) =>
          providerResponse(input) ??
          (init?.method === 'PUT'
            ? failure('VALIDATION_ERROR')
            : String(input).endsWith('/subscriptions')
              ? response({ ...plan, effectiveStatus: 'suspended' })
              : response(profile)),
      );
    render(<OwnerSettings session={session} locale="es" fetchImpl={fetchImpl} />);
    await screen.findByText('Suspendida');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se guardaron');
  });
});
