import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MfaStep } from './MfaStep';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const reply = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status });

describe('MfaStep recovery codes (SEC-005)', () => {
  it('shows freshly issued recovery codes once and continues only after the user confirms', async () => {
    const codes = ['AAAAA-BBBBB', 'CCCCC-DDDDD'];
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/x' }))
      .mockResolvedValueOnce(reply({ state: 'verified', recoveryCodes: codes }));
    const onVerified = vi.fn();
    render(
      <MfaStep locale="es" session={{ tenantId: 't-1' }} mode="enroll" onVerified={onVerified} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Configurar autenticador' }));
    await screen.findByLabelText('Código de 6 dígitos');
    fireEvent.change(screen.getByLabelText('Código de 6 dígitos'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verificar' }));

    await screen.findByRole('heading', { name: 'Guarda tus códigos de recuperación' });
    expect(screen.getByText('AAAAA-BBBBB')).toBeInTheDocument();
    expect(onVerified).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Ya los guardé' }));
    expect(onVerified).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('AAAAA-BBBBB')).not.toBeInTheDocument();
  });

  it('answers the challenge with a recovery code', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ error: 'x' }, 401))
      .mockResolvedValueOnce(reply({ state: 'verified' }));
    const onVerified = vi.fn();
    render(
      <MfaStep
        locale="es"
        session={{ tenantId: 't-1' }}
        mode="challenge"
        onVerified={onVerified}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Perdí mi autenticador/ }));
    fireEvent.change(screen.getByLabelText('Código de recuperación'), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verificar' }));
    expect(screen.getByRole('alert')).toHaveTextContent('código de recuperación válido');

    fireEvent.change(screen.getByLabelText('Código de recuperación'), {
      target: { value: 'AAAAA-BBBBB' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verificar' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('incorrecto o ya usado'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Verificar' }));
    await waitFor(() => expect(onVerified).toHaveBeenCalled());
    const body = JSON.parse(String((fetchSpy.mock.calls[1]?.[1] as RequestInit).body));
    expect(body).toEqual({ recoveryCode: 'AAAAA-BBBBB' });
  });
});
