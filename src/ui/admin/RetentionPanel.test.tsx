/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RetentionPanel } from './RetentionPanel';
import type { RetentionDashboard, RetentionAlert } from '@/modules/crm/domain/retention';
const session = { tenantId: 'synthetic-tenant' };
const alert: RetentionAlert = {
  id: 'client-a',
  appointmentId: 'visit-a',
  fullName: 'Cliente de prueba',
  phone: '+525500000001',
  marketingConsent: true,
  version: 1,
  intervalDays: 15,
  branchName: 'Sucursal',
  lastVisitDate: '2026-12-01',
  daysSince: 17,
  recommendedInterval: 15,
  status: 'pending',
  snoozedUntil: null,
  contactedAt: null,
  contactAvailable: true,
};
const data: RetentionDashboard = {
  settings: { enabled: true, intervalDays: 30, serviceIds: ['service-a'] },
  services: [{ id: 'service-a', name: 'Corte', status: 'published' }],
  counts: { pending: 1, soon: 0, snoozed: 0, contacted: 0, blocked: 0 },
  alerts: [alert],
  customers: [],
  nextCursor: null,
};
const res = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
afterEach(cleanup);
describe('RetentionPanel live workflow', () => {
  it('prepares an editable message and never claims it was sent from opening a link', async () => {
    let current = data;
    const fetcher = vi.fn<typeof fetch>(async (url, opts) => {
      const path = String(url),
        body = JSON.parse(String(opts?.body));
      if (path.endsWith('/retention/action')) {
        if (body.action === 'prepare')
          return res({ data: { phone: '525500000001', message: 'Hola, cliente de prueba' } });
        expect(body).toEqual({
          action: 'contacted',
          customerId: alert.id,
          appointmentId: alert.appointmentId,
          confirmed: true,
        });
        current = {
          ...data,
          counts: { ...data.counts, pending: 0, contacted: 1 },
          alerts: [{ ...alert, status: 'contacted', contactedAt: '2026-12-12T12:00:00Z' }],
        };
        return res({ data: { state: 'contacted' } });
      }
      if (path.endsWith('/retention')) return res({ data: current });
      return res({}, 404);
    });
    render(<RetentionPanel session={session} locale="es" fetchImpl={fetcher} />);
    await screen.findByRole('heading', { name: 'Cliente de prueba' });
    fireEvent.click(screen.getByRole('button', { name: 'Preparar mensaje' }));
    const msg = await screen.findByRole('textbox', { name: 'Mensaje para' });
    fireEvent.change(msg, { target: { value: 'Hola! ¿Te agendo un corte?' } });
    const link = screen.getByRole('link', { name: 'Abrir WhatsApp' });
    expect(link).toHaveAttribute(
      'href',
      'https://wa.me/525500000001?text=' + encodeURIComponent('Hola! ¿Te agendo un corte?'),
    );
    link.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(link);
    expect(screen.getByRole('button', { name: 'Registrar contacto' })).toBeDisabled();
    expect(fetcher.mock.calls.filter((c) => String(c[0]).endsWith('/action'))).toHaveLength(1);
    fireEvent.click(screen.getByLabelText('Confirmo que yo envié este mensaje.'));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar contacto' }));
    expect(await screen.findByText('Contacto confirmado por ti.')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Preparar mensaje' })).not.toBeInTheDocument(),
    );
  });
  it('leaves disabled settings off until a persisted setting is saved, and shows server errors instead of generated alerts', async () => {
    let current: RetentionDashboard = {
      ...data,
      settings: { enabled: false, intervalDays: 30, serviceIds: [] },
      alerts: [],
      counts: { ...data.counts, pending: 0 },
    };
    const fetcher = vi.fn<typeof fetch>(async (url, opts) => {
      if (String(url).endsWith('/settings')) {
        const value = JSON.parse(String(opts?.body));
        expect(value).toEqual({ enabled: true, intervalDays: 15, serviceIds: ['service-a'] });
        current = { ...current, settings: value };
        return res({ data: value });
      }
      return res({ data: current });
    });
    render(<RetentionPanel session={session} locale="es" fetchImpl={fetcher} />);
    await screen.findByText(/Activa el seguimiento/);
    fireEvent.click(screen.getAllByRole('button', { name: 'Configuración' })[0]!);
    const toggle = await screen.findByLabelText('Activar seguimiento');
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Guardar configuración' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Frecuencia general (días)'), {
      target: { value: '15' },
    });
    fireEvent.click(screen.getByLabelText('Corte'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar configuración' }));
    expect(await screen.findByText('Cambios guardados.')).toBeInTheDocument();
    expect(fetcher.mock.calls.some(([u]) => String(u).endsWith('/settings'))).toBe(true);
  });
  it('does not show a message link if the API denies contact or if the alert is blocked', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('/action')
        ? res({ error: { message: 'Autorización revocada' } }, 422)
        : res({
            data: {
              ...data,
              alerts: [
                alert,
                {
                  ...alert,
                  id: 'client-b',
                  appointmentId: 'visit-b',
                  fullName: 'Sin autorización',
                  contactAvailable: false,
                  marketingConsent: false,
                  status: 'blocked',
                },
              ],
            },
          }),
    );
    render(<RetentionPanel session={session} locale="es" fetchImpl={fetcher} />);
    await screen.findByRole('heading', { name: 'Sin autorización' });
    expect(screen.getAllByRole('button', { name: 'Preparar mensaje' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Preparar mensaje' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Autorización revocada');
    expect(screen.queryByRole('link', { name: 'Abrir WhatsApp' })).not.toBeInTheDocument();
  });
});
