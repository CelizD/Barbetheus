import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { LobbyKiosk } from './LobbyKiosk';

afterEach(cleanup);

describe('LobbyKiosk (/kiosk/[slug] — Wave 3)', () => {
  it('completes both appointment check-in and walk-in queue ticketing flows', () => {
    render(<LobbyKiosk slug="barberia-roma" initialLocale="es" />);
    expect(screen.getByRole('heading', { level: 1, name: /Bienvenido/i })).toBeInTheDocument();

    // Check-in flow
    fireEvent.click(screen.getByRole('button', { name: /Ya tengo cita/i }));
    fireEvent.change(screen.getByLabelText(/Tu nombre, teléfono o código/i), {
      target: { value: 'Diego Morales' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar llegada' }));
    expect(screen.getByText('CHK-104')).toBeInTheDocument();

    // Reset and walk-in flow
    fireEvent.click(screen.getByRole('button', { name: /Nuevo cliente/i }));
    fireEvent.click(screen.getByRole('button', { name: /Vengo sin cita/i }));
    fireEvent.change(screen.getByLabelText('Tu nombre'), {
      target: { value: 'Fernando Castro' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Obtener mi turno' }));
    expect(screen.getByText(/W-016/i)).toBeInTheDocument();

    // Toggle EN
    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
    expect(screen.getByRole('button', { name: /Next guest/i })).toBeInTheDocument();
  });
});
