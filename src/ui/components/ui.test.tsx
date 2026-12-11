import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import HomePage from '@/app/page';
import { Badge } from './Badge';
import { StatusState } from './StatusState';

describe('UI primitives and HomePage accessibility (UI_UX_DESIGN_SYSTEM.md, NFR-006)', () => {
  it('renders Badge with semantic tone and non-color indicator', () => {
    render(<Badge tone="success">Operativo</Badge>);
    expect(screen.getByText('Operativo')).toBeInTheDocument();
    expect(screen.getByText('✓')).toHaveAttribute('aria-hidden', 'true');
  });

  it('renders StatusState with appropriate ARIA role and localized copy', () => {
    const { rerender } = render(<StatusState state="loading" locale="es" />);
    expect(screen.getByRole('status')).toHaveTextContent('Cargando información...');

    rerender(<StatusState state="offline" locale="en" detail="Check your connection." />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Offline.');
    expect(alert).toHaveTextContent('Check your connection.');

    rerender(<StatusState state="forbidden" locale="es" />);
    expect(screen.getByRole('alert')).toHaveTextContent('No tienes permiso');
  });

  it('renders HomePage with main landmark, heading hierarchy, features, and pricing plans', () => {
    render(<HomePage />);
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: /El sistema todo en uno para operar y hacer crecer tu barbería/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        level: 2,
        name: /Todo lo que necesitas en el mostrador/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        level: 2,
        name: /Planes simples que escalan con tus sucursales/i,
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('Agenda sin dobles reservas')).toBeInTheDocument();
    expect(screen.getByText('Growth')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Super-Admin' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Consola Operativa' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Iniciar sesión/i }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: /Crear mi barbería/i }).length).toBeGreaterThan(0);
  });
});
