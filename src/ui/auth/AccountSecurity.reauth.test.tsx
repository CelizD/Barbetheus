/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSecurity } from './AccountSecurity';
import { saveActiveSession } from './session-store';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const enrolled = (verified: boolean) =>
  json({ data: { enrolled: true, sessionMfaVerified: verified } });
const success = () =>
  json({ data: { reauthenticatedAt: new Date().toISOString(), mfaVerified: true } });

function confirmIdentity(password: string, code?: string) {
  fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: password } });
  if (code !== undefined) {
    fireEvent.change(screen.getByLabelText('Código de 6 dígitos'), { target: { value: code } });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar contraseña' }));
}

beforeEach(() => saveActiveSession({ tenantId: 'test-tenant', roleCode: 'owner' }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

describe('AccountSecurity reauthentication challenges', () => {
  it('requires the authenticator code before submitting when MFA is enrolled but unverified', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(enrolled(false))
      .mockResolvedValueOnce(success());
    render(<AccountSecurity />);
    await screen.findByText('Autenticador activo');
    const password = crypto.randomUUID();
    confirmIdentity(password, '12');
    expect(screen.getByRole('alert')).toHaveTextContent('Ingresa un código numérico de 6 dígitos');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    confirmIdentity(password, '123456');
    expect(await screen.findByText('Contraseña confirmada.')).toBeVisible();
    expect(JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body))).toEqual({
      password,
      totpCode: '123456',
    });
    expect(screen.getByText('Esta sesión está verificada con MFA')).toBeVisible();
    expect(screen.queryByLabelText('Código de 6 dígitos')).not.toBeInTheDocument();
  });

  it('recovers when the server asks for MFA after the initial status has become stale', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(enrolled(true))
      .mockResolvedValueOnce(json({ error: { code: 'MFA_REQUIRED' } }, 403))
      .mockResolvedValueOnce(success());
    render(<AccountSecurity />);
    await screen.findByText('Autenticador activo');
    const password = crypto.randomUUID();
    confirmIdentity(password);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Tu cuenta tiene un autenticador activo',
    );
    expect(screen.getByLabelText('Contraseña')).toHaveValue('');
    expect(screen.getByLabelText('Código de 6 dígitos')).toBeVisible();
    confirmIdentity(password, '234567');
    expect(await screen.findByText('Contraseña confirmada.')).toBeVisible();
    expect(JSON.parse(String(fetchSpy.mock.calls[2]?.[1]?.body))).toEqual({
      password,
      totpCode: '234567',
    });
  });

  it('keeps a verified session password-only and differentiates wrong credentials, domain mismatch, and permission errors', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(enrolled(true))
      .mockResolvedValueOnce(json({ error: { code: 'UNAUTHORIZED' } }, 401))
      .mockResolvedValueOnce(
        json({ error: { code: 'FORBIDDEN', details: [{ field: 'origin' }] } }, 403),
      )
      .mockResolvedValueOnce(json({ error: { code: 'FORBIDDEN' } }, 403))
      .mockResolvedValueOnce(success());
    render(<AccountSecurity />);
    await screen.findByText('Autenticador activo');
    const password = crypto.randomUUID();
    confirmIdentity(password);
    expect(await screen.findByRole('alert')).toHaveTextContent('Contraseña o código incorrecto');
    confirmIdentity(password);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'no coincide con el dominio autorizado',
    );
    confirmIdentity(password);
    expect(await screen.findByRole('alert')).toHaveTextContent('no tiene permiso');
    confirmIdentity(password);
    expect(await screen.findByText('Contraseña confirmada.')).toBeVisible();
    expect(JSON.parse(String(fetchSpy.mock.calls[4]?.[1]?.body))).toEqual({ password });
  });
});
