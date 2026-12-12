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
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('LoginFlow (WCAG 2.2 AA email+password role login & real TOTP MFA)', () => {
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
    expect(screen.getByRole('alert')).toHaveTextContent('Ingresa tu correo y tu contraseña.');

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

  it('does not store the session nor redirect until the TOTP challenge is answered (SEC-005)', async () => {
    const loginBody = {
      data: {
        tenantId: 't-1',
        userId: 'u-owner',
        roleCode: 'owner',
        displayName: 'Ana Dueña',
        businessName: 'Barbería Norte',
        slug: 'barberia-norte',
        redirectPath: '/admin',
        mfaState: 'challenge',
      },
    };
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(loginBody), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { state: 'verified' } }), { status: 200 }),
      );

    render(<LoginFlow initialLocale="es" />);
    fireEvent.change(screen.getByLabelText('Correo electrónico'), {
      target: { value: 'ana@barberianorte.com' },
    });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'Owner2026!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Entrar a mi estación' }));

    await waitFor(() => {
      expect(screen.getByText('Verificación en dos pasos')).toBeInTheDocument();
    });
    expect(window.sessionStorage.getItem('barbetheus_active_session_v1')).toBeNull();
    expect(screen.queryByText('Sesión verificada')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Código de 6 dígitos'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verificar' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Ingresa un código numérico de 6 dígitos.');

    fireEvent.change(screen.getByLabelText('Código de 6 dígitos'), { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verificar' }));

    await waitFor(() => {
      expect(screen.getByText('Sesión verificada')).toBeInTheDocument();
    });
    expect(screen.getByText('Acceso verificado')).toBeInTheDocument();
    // Browser sessions travel as an HttpOnly cookie: no credential is ever stored by scripts.
    const stored = window.sessionStorage.getItem('barbetheus_active_session_v1') ?? '';
    expect(stored).toContain('barberia-norte');
    expect(stored).not.toContain('bearerToken');
    const loginCall = fetchSpy.mock.calls[0];
    expect((loginCall?.[1] as RequestInit).headers).toMatchObject({
      'X-Session-Delivery': 'cookie',
    });
    const verifyCall = fetchSpy.mock.calls[1];
    expect(verifyCall?.[0]).toBe('/api/v1/iam/mfa/verify');
    expect(JSON.parse(String((verifyCall?.[1] as RequestInit).body))).toEqual({ code: '654321' });
  });

  it('forces TOTP enrollment for an owner without authenticator and shows wrong-code feedback', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              tenantId: 't-1',
              userId: 'u-owner',
              roleCode: 'owner',
              displayName: 'Ana',
              businessName: 'Norte',
              slug: 'norte',
              sessionToken: 'tok-owner-abcdef',
              redirectPath: '/admin',
              mfaState: 'enrollment_required',
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: { secret: 'ABCDEFGHIJKLMNOP', otpauthUri: 'otpauth://totp/BARBETHEUS:Ana' },
          }),
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(new Response('{"error":{"code":"UNAUTHORIZED"}}', { status: 401 }));

    render(<LoginFlow initialLocale="es" />);
    fireEvent.change(screen.getByLabelText('Correo electrónico'), {
      target: { value: 'ana@norte.com' },
    });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'Owner2026!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Entrar a mi estación' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Configurar autenticador' }));
    expect(await screen.findByText('ABCD EFGH IJKL MNOP')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Código de 6 dígitos'), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verificar' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Código incorrecto o vencido');
    });
    expect(screen.queryByText('Sesión verificada')).not.toBeInTheDocument();
  });

  it('shows accessible error alert when /api/v1/iam/login rejects credentials and supports ES/EN toggle', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Unauthorized', { status: 401 }),
    );

    render(<LoginFlow initialLocale="es" />);
    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
    expect(screen.getByText('Sign in to BARBETHEUS')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'bad@shop.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong-pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to my workspace' }));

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
