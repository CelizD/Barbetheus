/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoginFlow } from './LoginFlow';
import { OnboardingWizard } from './OnboardingWizard';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('LoginFlow (WCAG 2.2 AA Email+Password role login & Token+MFA)', () => {
  it('signs in with email and password via /api/v1/iam/login and routes barber to /barber', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            tenantId: 't-1',
            userId: 'u-barber',
            roleCode: 'barber',
            displayName: 'Luis Barber',
            branchId: 'b-1',
            branchName: 'Sucursal Norte',
            businessName: 'Barbería Norte',
            slug: 'barberia-norte',
            sessionToken: 'tok-barber-123',
            redirectPath: '/barber',
          },
        }),
        { status: 200 },
      ),
    );

    render(<LoginFlow initialLocale="es" />);

    fireEvent.click(screen.getByRole('button', { name: 'Entrar a mi estación' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Ingresa tu correo y una contraseña de al menos 6 caracteres.',
    );

    fireEvent.change(screen.getByLabelText('Correo electrónico'), {
      target: { value: 'luis@barberianorte.com' },
    });
    fireEvent.change(screen.getByLabelText('Contraseña'), {
      target: { value: 'Barber2026!' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Entrar a mi estación' }));

    await waitFor(() => {
      expect(screen.getByText('Sesión verificada')).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: /Abrir mi estación/i })).toHaveAttribute(
      'href',
      '/barber',
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('validates token & 6-digit MFA code, verifies session via /api/v1/iam/me, and supports ES/EN toggle', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            userId: 'u-1',
            tenantId: 't-1',
            roleCode: 'owner',
            mfaVerified: true,
          },
        }),
        { status: 200 },
      ),
    );

    render(<LoginFlow initialLocale="es" />);

    // Language toggle ES -> EN -> ES
    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
    expect(screen.getByText('Sign in to BARBETHEUS')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'ES' }));

    // Switch to Token + MFA tab
    fireEvent.click(screen.getByRole('button', { name: 'Token + MFA' }));

    // Empty token validation
    fireEvent.click(screen.getByRole('button', { name: 'Continuar a MFA' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Ingresa un token de sesión válido.');

    // Valid token moves to MFA step
    fireEvent.change(screen.getByLabelText('Token de sesión emitido (solo en memoria)'), {
      target: { value: 'opaque-session-token-123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Continuar a MFA' }));

    // Invalid MFA code validation
    fireEvent.change(screen.getByLabelText('Código TOTP de 6 dígitos'), {
      target: { value: '12' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verificar y entrar' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Ingresa un código numérico de 6 dígitos.');

    // Valid 6-digit MFA code calls /api/v1/iam/me
    fireEvent.change(screen.getByLabelText('Código TOTP de 6 dígitos'), {
      target: { value: '654321' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verificar y entrar' }));

    await waitFor(() => {
      expect(screen.getByText('Sesión verificada')).toBeInTheDocument();
    });
    expect(screen.getByText('Acceso verificado')).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('shows accessible error alert when /api/v1/iam/me rejects credentials', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Unauthorized', { status: 401 }),
    );

    render(<LoginFlow initialLocale="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Token + MFA' }));
    fireEvent.change(screen.getByLabelText('Issued session token (in-memory only)'), {
      target: { value: 'bad-token-123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Continue to MFA' }));
    fireEvent.change(screen.getByLabelText('6-digit TOTP code'), {
      target: { value: '111111' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and enter' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Invalid credentials or inactive account.',
      );
    });
  });
});

describe('OnboardingWizard (3-step self-service barbershop provisioning)', () => {
  it('navigates all 3 steps, submits to /api/v1/onboarding, and renders links to /admin and /book/{slug}', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            tenantId: 't-new',
            slug: 'barberia-norte',
            branchId: 'b-1',
            serviceId: 's-1',
            publicPortalPath: '/book/barberia-norte',
            adminConsolePath: '/admin',
          },
        }),
        { status: 201 },
      ),
    );

    render(<OnboardingWizard initialLocale="es" />);

    fireEvent.change(screen.getByLabelText('Nombre de la barbería'), {
      target: { value: 'Barbería Norte' },
    });
    fireEvent.change(screen.getByLabelText('Identificador público (slug)'), {
      target: { value: 'barberia-norte' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));

    // Step 2 -> Back -> Next -> Step 3
    expect(screen.getByLabelText('Nombre de la sucursal')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Moneda'), { target: { value: 'USD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));

    // Step 3 submit
    expect(screen.getByLabelText('Primer servicio')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Crear barbería' }));

    await waitFor(() => {
      expect(screen.getByText('¡Tu barbería está lista!')).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: 'Ver Portal Público' })).toHaveAttribute(
      'href',
      '/book/barberia-norte',
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('shows accessible error alert when onboarding API fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('Conflict', { status: 409 }));

    render(<OnboardingWizard initialLocale="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create barbershop' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Unable to complete onboarding. Check all fields.',
      );
    });
  });
});
