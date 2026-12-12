/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReauthPrompt } from './ReauthPrompt';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const session = { tenantId: 't-1', bearerToken: 'tok-123456789' } as const;

describe('ReauthPrompt (SEC-004)', () => {
  it('posts the password to /iam/reauth and reports success', async () => {
    const onDone = vi.fn();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{"data":{}}', { status: 200 }));
    render(<ReauthPrompt locale="es" session={session} onDone={onDone} />);
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'Secreta2026!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('/api/v1/iam/reauth');
  });

  it('shows distinct accessible errors for wrong password and lockout', async () => {
    const onDone = vi.fn();
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{"error":{"code":"UNAUTHORIZED"}}', { status: 401 }))
      .mockResolvedValueOnce(new Response('{"error":{"code":"RATE_LIMITED"}}', { status: 429 }));
    render(<ReauthPrompt locale="en" session={session} onDone={onDone} />);
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Wrong password.'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Too many attempts'));
    expect(onDone).not.toHaveBeenCalled();
  });
});
