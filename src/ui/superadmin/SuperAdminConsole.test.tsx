/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SuperAdminConsole } from './SuperAdminConsole';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SuperAdminConsole (Volantius multi-tenant governance UI)', () => {
  it('starts without demo tenants, switches ES/EN locale, and connects to live /api/v1/superadmin/tenants', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            items: [
              {
                tenantId: 't-live-1',
                slug: 'barberia-live',
                name: 'Barbería Live',
                status: 'active',
                activeBranches: 2,
                planCode: 'enterprise',
                subscriptionStatus: 'active',
                activeSupportGrants: 1,
              },
              {
                tenantId: 't-live-2',
                slug: 'new',
                name: 'New shop',
                status: 'active',
                activeBranches: 1,
                planCode: null,
                subscriptionStatus: null,
                activeSupportGrants: 0,
              },
            ],
          },
        }),
        { status: 200 },
      ),
    );

    render(<SuperAdminConsole initialLocale="es" />);
    expect(screen.queryByText('Barbería Central MX')).not.toBeInTheDocument();
    expect(screen.getByText('Sin conexión')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
    expect(screen.getByText('Not connected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'ES' }));

    fireEvent.change(screen.getByLabelText('Token de sesión volantius_support (solo en memoria)'), {
      target: { value: 'support-token-123456' },
    });
    fireEvent.change(screen.getByLabelText('Tenant de contexto (UUID)'), {
      target: { value: '11111111-1111-4111-8111-111111111111' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cargar plataforma en vivo' }));

    await waitFor(() => {
      expect(screen.getByText('Barbería Live')).toBeInTheDocument();
    });
    expect(screen.getByText('Conectado a API en vivo')).toBeInTheDocument();
    expect(screen.getByText(/Sin plan · Sin suscripción/)).toBeInTheDocument();
    expect(screen.queryByText(/free/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Tenant de contexto (UUID)'), {
      target: { value: 'new-context' },
    });
    expect(screen.queryByText('Barbería Live')).not.toBeInTheDocument();
  });

  it('displays accessible error alert when superadmin API rejects credentials', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));

    render(<SuperAdminConsole initialLocale="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Load live platform' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Unable to load platform data. Verify volantius_support role and MFA.',
      );
    });
  });
});
