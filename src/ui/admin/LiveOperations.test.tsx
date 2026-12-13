/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveOperations } from './LiveOperations';
const session = { tenantId: 'tenant-a', branchId: 'branch-a' };
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const props = {
  section: 'crm' as const,
  session,
  branchId: 'branch-a',
  currency: 'MXN' as const,
  locale: 'es' as const,
  role: 'owner',
};
afterEach(cleanup);
describe('Live operational forms', () => {
  it('reads persisted customers and does not report successful writes when API rejects them', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response({
          data: [
            {
              id: 'one',
              fullName: 'Cliente guardado',
              email: null,
              phone: null,
              status: 'active',
              pointsBalance: 0,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        response({ error: { code: 'CONFLICT', message: 'Cliente duplicado' } }, 409),
      );
    render(<LiveOperations {...props} fetchImpl={fetcher} />);
    expect(await screen.findByText('Cliente guardado')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nombre completo'), {
      target: { value: 'Nuevo cliente' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar cliente' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Cliente duplicado');
    expect(screen.queryByText('Registro guardado.')).not.toBeInTheDocument();
    expect(fetcher.mock.calls[1]?.[1]?.method).toBe('POST');
    expect(fetcher.mock.calls[1]?.[1]?.body).toContain('Nuevo cliente');
  });
  it('fails closed on load failures and prompts for identity verification', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response({ error: { code: 'MFA_REQUIRED', message: 'Verificación necesaria' } }, 403),
      );
    render(<LiveOperations {...props} fetchImpl={fetcher} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Verificación necesaria');
    expect(screen.getByRole('link', { name: 'Confirmar identidad' })).toHaveAttribute(
      'href',
      '/security',
    );
    expect(screen.queryByText('Directorio de clientes')).not.toBeInTheDocument();
  });
  it('registers successfully only after server confirmation and reloads actual records', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response({ data: [] }))
      .mockResolvedValueOnce(response({ data: { id: 'new' } }, 201))
      .mockResolvedValueOnce(
        response({
          data: [
            {
              id: 'new',
              fullName: 'Cliente nuevo',
              email: null,
              phone: null,
              status: 'active',
              pointsBalance: 0,
            },
          ],
        }),
      );
    render(<LiveOperations {...props} fetchImpl={fetcher} />);
    await screen.findByText('Nuevo cliente');
    fireEvent.change(screen.getByLabelText('Nombre completo'), {
      target: { value: 'Cliente nuevo' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar cliente' }));
    await waitFor(() => expect(screen.getByText('Registro guardado.')).toBeInTheDocument());
    expect(await screen.findByText('Cliente nuevo')).toBeInTheDocument();
  });
});
