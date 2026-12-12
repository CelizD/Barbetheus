import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PasswordResetFlow } from './PasswordResetFlow';

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

const ok = (status = 200) =>
  vi.fn(async () => new Response('{}', { status })) as unknown as typeof fetch;

describe('PasswordResetFlow (SEC-004)', () => {
  it('requests a link and shows the same neutral confirmation', async () => {
    const fetchImpl = ok(202);
    render(<PasswordResetFlow mode="request" fetchImpl={fetchImpl} />);
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Ingresa un correo válido.');
    fireEvent.change(screen.getByLabelText('Correo electrónico'), {
      target: { value: 'ana@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Revisa tu correo'));
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/v1/iam/password-reset/request',
      expect.objectContaining({ body: JSON.stringify({ email: 'ana@example.com' }) }),
    );
  });

  it('reads the token from the URL fragment, scrubs it, validates and submits the new password', async () => {
    window.history.replaceState(null, '', '/reset-password#token=abcDEF_123-xyz');
    const fetchImpl = ok(200);
    render(<PasswordResetFlow mode="confirm" fetchImpl={fetchImpl} />);
    await waitFor(() => expect(window.location.hash).toBe(''));

    fireEvent.change(screen.getByLabelText('Nueva contraseña'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Usa al menos 10 caracteres.');

    fireEvent.change(screen.getByLabelText('Nueva contraseña'), {
      target: { value: 'NuevaClaveSegura1' },
    });
    fireEvent.change(screen.getByLabelText('Repite la contraseña'), {
      target: { value: 'Otra distinta 1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Las contraseñas no coinciden.');

    fireEvent.change(screen.getByLabelText('Repite la contraseña'), {
      target: { value: 'NuevaClaveSegura1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Contraseña actualizada'),
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/v1/iam/password-reset/confirm',
      expect.objectContaining({
        body: JSON.stringify({ token: 'abcDEF_123-xyz', newPassword: 'NuevaClaveSegura1' }),
      }),
    );
  });

  it('shows clear errors for a missing or rejected link', async () => {
    const { unmount } = render(<PasswordResetFlow mode="confirm" fetchImpl={ok(200)} />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('no es válido'));
    unmount();

    window.history.replaceState(null, '', '/reset-password#token=expiredtoken123456');
    render(<PasswordResetFlow mode="confirm" fetchImpl={ok(400)} />);
    await waitFor(() => screen.getByLabelText('Nueva contraseña'));
    fireEvent.change(screen.getByLabelText('Nueva contraseña'), {
      target: { value: 'NuevaClaveSegura1' },
    });
    fireEvent.change(screen.getByLabelText('Repite la contraseña'), {
      target: { value: 'NuevaClaveSegura1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('venció'));
  });
});
