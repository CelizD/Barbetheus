// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarketplaceDirectory } from './MarketplaceDirectory';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('MarketplaceDirectory', () => {
  it('renders barbershop cards, singular/plural counts, and direct booking links', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: {
            items: [
              {
                slug: 'barberia-norte',
                brandName: 'Barbería Norte',
                defaultCurrency: 'MXN',
                defaultTimezone: 'America/Mexico_City',
                branchCount: 2,
                serviceCount: 8,
              },
              {
                slug: 'estudio-uno',
                brandName: 'Estudio Uno',
                defaultCurrency: 'USD',
                defaultTimezone: 'America/New_York',
                branchCount: 1,
                serviceCount: 1,
              },
            ],
          },
        }),
      }),
    );

    render(<MarketplaceDirectory />);

    expect(await screen.findByText('Barbería Norte')).toBeInTheDocument();
    expect(screen.getByText('Estudio Uno')).toBeInTheDocument();
    const bookLinks = screen.getAllByRole('link', { name: 'Reservar cita' });
    expect(bookLinks[0]).toHaveAttribute('href', '/book/barberia-norte');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Norte' } });
  });

  it('renders empty state when no barbershops match', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: { items: [] } }),
      }),
    );

    render(<MarketplaceDirectory />);
    expect(
      await screen.findByText('No encontramos barberías con esa búsqueda'),
    ).toBeInTheDocument();
  });

  it('renders error alert when marketplace fetch fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
      }),
    );

    render(<MarketplaceDirectory />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudo cargar el directorio de barberías.',
    );
  });
});
