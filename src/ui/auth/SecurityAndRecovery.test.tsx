/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSecurity } from './AccountSecurity';
import { RecoveryFlow } from './RecoveryFlow';
import { saveActiveSession } from './session-store';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('AccountSecurity (TOTP enrollment + reauth)', () => {
  beforeEach(() => {
    saveActiveSession({ tenantId: 't-1', bearerToken: 'tok-123456789012345678' });
  });

  it('returns a Volantius operator to the platform workspace after MFA', async () => {
    saveActiveSession({ tenantId: 'platform', roleCode: 'volantius_support' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      json({ data: { enrolled: true, sessionMfaVerified: true } }),
    );
    render(<AccountSecurity initialLocale="es" />);
    await screen.findByText('Autenticador activo');
    const links = screen.getAllByRole('link');
    expect(links.some((link) => link.getAttribute('href') === '/superadmin')).toBe(true);
    expect(links.some((link) => link.getAttribute('href') === '/billing')).toBe(false);
  });

  it('enrolls an authenticator: begin -> shows secret once -> confirm with a 6-digit code', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ data: { enrolled: false, sessionMfaVerified: false } }))
      .mockResolvedValueOnce(
        json({ data: { secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://x' } }, 201),
      )
      .mockResolvedValueOnce(json({ data: { verified: true } }))
      .mockResolvedValueOnce(json({ data: { enrolled: true, sessionMfaVerified: true } }));

    render(<AccountSecurity initialLocale="es" />);
    await screen.findByText('Sin autenticador');

    fireEvent.click(screen.getByRole('button', { name: 'Generar clave' }));
    expect(await screen.findByTestId('totp-secret')).toHaveTextContent('JBSWY3DPEHPK3PXP');

    fireEvent.change(screen.getByLabelText('Código de 6 dígitos'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verificar y activar' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Ingresa un código numérico de 6 dígitos.');

    fireEvent.change(screen.getByLabelText('Código de 6 dígitos'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verificar y activar' }));
    await waitFor(() => {
      expect(screen.getByText('Autenticador activo')).toBeInTheDocument();
    });
    expect(screen.getByText('Esta sesión está verificada con MFA')).toBeInTheDocument();
    const confirmBody = JSON.parse(String(fetchSpy.mock.calls[2]![1]!.body)) as Record<
      string,
      string
    >;
    expect(confirmBody).toEqual({ action: 'confirm', code: '123456' });
  });

  it('asks to confirm the password when the server demands reauthentication', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ data: { enrolled: false, sessionMfaVerified: false } }))
      .mockResolvedValueOnce(json({ error: { code: 'REAUTH_REQUIRED' } }, 403));
    render(<AccountSecurity initialLocale="en" />);
    await screen.findByText('No authenticator');
    fireEvent.click(screen.getByRole('button', { name: 'Generate key' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Confirm your password first');
    });
  });

  it('tells the user to sign in when the tab has no session', async () => {
    window.sessionStorage.clear();
    render(<AccountSecurity initialLocale="es" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('No hay una sesión activa');
  });
});

describe('RecoveryFlow', () => {
  it('requests a link without revealing whether the e-mail exists', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ data: { accepted: true } }));
    render(<RecoveryFlow initialLocale="es" />);
    fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: 'x@y.co' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Si el correo está registrado');
    expect(JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body))).toEqual({
      action: 'request_reset',
      email: 'x@y.co',
    });
  });

  it('reads the token from the URL fragment and confirms the new password', async () => {
    window.history.replaceState(
      null,
      '',
      '/recover?mode=reset&email=ana%40y.co#token=tok-abcdefghijklmnop',
    );
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ data: { passwordUpdated: true } }));
    render(<RecoveryFlow initialLocale="en" />);
    fireEvent.change(await screen.findByLabelText('New password (at least 10 characters)'), {
      target: { value: 'Brand-new-pass-2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Password updated');
    expect(JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body))).toEqual({
      action: 'confirm_reset',
      email: 'ana@y.co',
      token: 'tok-abcdefghijklmnop',
      newPassword: 'Brand-new-pass-2026',
    });
  });

  it('shows a clear error for an expired link', async () => {
    window.history.replaceState(null, '', '/recover#token=tok-expired-expired-1');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json({ error: {} }, 401));
    render(<RecoveryFlow initialLocale="en" />);
    fireEvent.change(await screen.findByLabelText('Email address'), {
      target: { value: 'a@b.co' },
    });
    fireEvent.change(await screen.findByLabelText('New password (at least 10 characters)'), {
      target: { value: 'Brand-new-pass-2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid or expired');
  });
});
