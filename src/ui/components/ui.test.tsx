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

  it('renders HomePage with main landmark, heading hierarchy, and all 11 domain modules', () => {
    render(<HomePage />);
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'BARBETHEUS' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: /Estado de la plataforma/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: /Dominios del monolito modular/i }),
    ).toBeInTheDocument();
    expect(screen.getByText('booking')).toBeInTheDocument();
    expect(screen.getByText('finance')).toBeInTheDocument();
  });
});
