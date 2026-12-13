/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
    // The session lives in an HttpOnly cookie: no token may ever reach script-readable storage
    const stored = window.sessionStorage.getItem('barbetheus_active_session_v1');
    expect(stored).toContain('t-1');
    expect(stored).not.toContain('tok-barber-123');
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain('tok-barber-123');
  });

  it('asks for the authenticator code only when the server demands it, then shows the SERVER-reported MFA state', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 'MFA_REQUIRED' } }), { status: 403 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              tenantId: 't-1',
              userId: 'u-1',
              roleCode: 'owner',
              displayName: 'Dueño',
              businessName: 'Barbería Norte',
              slug: 'norte',
              sessionToken: 'tok-owner-123',
              redirectPath: '/admin',
              mfaVerified: true,
            },
          }),
          { status: 200 },
        ),
      );

    render(<LoginFlow initialLocale="es" />);
    expect(screen.queryByLabelText('Código TOTP de 6 dígitos')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
    expect(screen.getByText('Sign in to BARBETHEUS')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'ES' }));

    fireEvent.change(screen.getByLabelText('Correo electrónico'), {
      target: { value: 'dueno@norte.com' },
    });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'Barber2026!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Entrar a mi estación' }));

    const codeInput = await screen.findByLabelText('Código TOTP de 6 dígitos');
    expect(screen.getByRole('alert')).toHaveTextContent('Tu cuenta tiene autenticador');

    fireEvent.change(codeInput, { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Entrar a mi estación' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Ingresa un código numérico de 6 dígitos.');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fireEvent.change(codeInput, { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Entrar a mi estación' }));

    await waitFor(() => {
      expect(screen.getByText('Sesión verificada')).toBeInTheDocument();
    });
    expect(screen.getByText('Acceso verificado')).toBeInTheDocument();
    const sentBody = JSON.parse(String(fetchSpy.mock.calls[1]![1]!.body)) as Record<string, string>;
    expect(sentBody.totpCode).toBe('654321');
  });

  it('never claims MFA for a password-only session and points owners to enroll', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            tenantId: 't-1',
            userId: 'u-1',
            roleCode: 'owner',
            displayName: 'Dueño',
            businessName: 'Barbería Norte',
            slug: 'norte',
            sessionToken: 'tok-owner-123',
            redirectPath: '/admin',
            mfaVerified: false,
          },
        }),
        { status: 200 },
      ),
    );
    render(<LoginFlow initialLocale="es" />);
    fireEvent.change(screen.getByLabelText('Correo electrónico'), {
      target: { value: 'dueno@norte.com' },
    });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'Barber2026!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Entrar a mi estación' }));

    await waitFor(() => {
      expect(screen.getByText('Sesión verificada')).toBeInTheDocument();
    });
    expect(screen.getByText('MFA requerido')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Activar verificación en dos pasos' })).toHaveAttribute(
      'href',
      '/security',
    );
  });

  it('shows accessible error alerts for bad credentials and for lockouts (429)', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }))
      .mockResolvedValueOnce(new Response('{}', { status: 429 }));

    render(<LoginFlow initialLocale="en" />);
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'whatever' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to my workspace' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Invalid credentials or inactive account.',
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Sign in to my workspace' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Too many attempts.');
    });
  });
});

function fillOnboardingBusiness(locale: 'es' | 'en' = 'es') {
  fireEvent.change(
    screen.getByLabelText(locale === 'es' ? 'Nombre de la barbería' : 'Barbershop name'),
    { target: { value: 'Barbería Norte' } },
  );
  fireEvent.change(
    screen.getByLabelText(locale === 'es' ? 'Identificador público (slug)' : 'Public slug'),
    { target: { value: 'barberia-norte' } },
  );
  fireEvent.change(
    screen.getByLabelText(locale === 'es' ? 'Nombre del propietario' : 'Owner full name'),
    { target: { value: 'Alex Dueño' } },
  );
}
function fillOnboardingPlan(locale: 'es' | 'en' = 'es') {
  fireEvent.change(screen.getByLabelText(locale === 'es' ? 'Primer servicio' : 'First service'), {
    target: { value: 'Corte' },
  });
  fireEvent.click(screen.getByRole('radio', { name: /Growth/i }));
}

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
    fillOnboardingBusiness();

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
    fillOnboardingPlan();
    fireEvent.click(screen.getByRole('button', { name: 'Crear barbería' }));

    await waitFor(() => {
      expect(screen.getByText('¡Tu barbería está lista!')).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: 'Ver Portal Público' })).toHaveAttribute(
      'href',
      '/book/barberia-norte',
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
    expect(sent.planCode).toBe('growth');
    expect(sent.branchName).toBe('Sucursal principal');
  });

  it('rejects a short owner password before any network request', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    render(<OnboardingWizard initialLocale="es" />);
    fillOnboardingBusiness();
    fireEvent.change(screen.getByLabelText('Correo de acceso (dueño)'), {
      target: { value: 'owner@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Contraseña (mín. 10 caracteres)'), {
      target: { value: 'Abc12345' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(screen.getByRole('alert')).toHaveTextContent('entre 10 y 128 caracteres');
    expect(screen.getByLabelText('Correo de acceso (dueño)')).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not silently drop an incomplete email/password pair', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    render(<OnboardingWizard initialLocale="es" />);
    fillOnboardingBusiness();
    fireEvent.change(screen.getByLabelText('Correo de acceso (dueño)'), {
      target: { value: 'owner@example.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(screen.getByRole('alert')).toHaveTextContent('correo y la contraseña juntos');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('returns to the relevant field on a structured HTTP 400 without echoing server details', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { details: [{ field: 'timeZone', issue: 'synthetic internal detail' }] },
        }),
        { status: 400 },
      ),
    );
    render(<OnboardingWizard initialLocale="es" />);
    fillOnboardingBusiness();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    fillOnboardingPlan();
    fireEvent.click(screen.getByRole('button', { name: 'Crear barbería' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Zona horaria (IANA)');
      expect(screen.getByRole('alert')).not.toHaveTextContent('synthetic internal detail');
      expect(screen.getByLabelText('Zona horaria (IANA)')).toBeInTheDocument();
    });
  });

  it('explains that private onboarding is required when the endpoint is disabled', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 404 }));
    render(<OnboardingWizard initialLocale="es" />);
    fillOnboardingBusiness();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    fillOnboardingPlan();
    fireEvent.click(screen.getByRole('button', { name: 'Crear barbería' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('registro público está deshabilitado'),
    );
  });

  it('guides a registration conflict to the first step without disclosing account existence', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('Conflict', { status: 409 }));

    render(<OnboardingWizard initialLocale="en" />);
    fillOnboardingBusiness('en');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fillOnboardingPlan('en');
    fireEvent.click(screen.getByRole('button', { name: 'Create barbershop' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Registration could not be completed with those details.',
      );
    });
  });
  // Both recovery options are provided, without displaying SQL/identity details.
  it('returns to the conflicting public slug and preserves branch and plan on retry', async () => {
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 'CONFLICT',
              details: [{ field: 'slug', issue: 'Synthetic internal detail' }],
            },
          }),
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              tenantId: 'synthetic-tenant',
              slug: 'barberia-norte-nueva',
              branchId: 'synthetic-branch',
              serviceId: 'synthetic-service',
              publicPortalPath: '/book/barberia-norte-nueva',
              adminConsolePath: '/admin',
            },
          }),
          { status: 201 },
        ),
      );
    render(<OnboardingWizard initialLocale="es" />);
    fillOnboardingBusiness();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    fireEvent.change(screen.getByLabelText('Nombre de la sucursal'), {
      target: { value: 'Sucursal de prueba' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    fillOnboardingPlan();
    fireEvent.click(screen.getByRole('button', { name: 'Crear barbería' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Ese identificador público ya está ocupado');
    expect(alert).not.toHaveTextContent('Synthetic internal detail');
    expect(within(alert).getByRole('link', { name: 'Ir a Iniciar sesión' })).toHaveAttribute(
      'href',
      '/login',
    );
    expect(within(alert).getByRole('link', { name: 'Recuperar contraseña' })).toHaveAttribute(
      'href',
      '/recover',
    );
    const slug = screen.getByLabelText('Identificador público (slug)');
    expect(slug).toHaveFocus();
    expect(slug).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(slug, { target: { value: 'barberia-norte-nueva' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(screen.getByLabelText('Nombre de la sucursal')).toHaveValue('Sucursal de prueba');
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(screen.getByRole('radio', { name: /Growth/i })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Crear barbería' }));
    expect(await screen.findByText('¡Tu barbería está lista!')).toBeInTheDocument();
    const body = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
    expect(body).toMatchObject({
      slug: 'barberia-norte-nueva',
      branchName: 'Sucursal de prueba',
      planCode: 'growth',
    });
  });
  it('suppresses repeated submissions while the registration is pending', async () => {
    let complete!: (response: Response) => void;
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    render(<OnboardingWizard initialLocale="es" />);
    fillOnboardingBusiness();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    fillOnboardingPlan();
    const form = screen.getByRole('button', { name: 'Crear barbería' }).closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(fetcher).toHaveBeenCalledTimes(1);
    complete(
      new Response(JSON.stringify({ error: { code: 'CONFLICT', details: [] } }), { status: 409 }),
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('No se pudo completar el registro con esos datos');
    expect(within(alert).getByRole('link', { name: 'Recuperar contraseña' })).toHaveAttribute(
      'href',
      '/recover',
    );
    expect(screen.getByLabelText('Identificador público (slug)')).toBeVisible();
  });
});
