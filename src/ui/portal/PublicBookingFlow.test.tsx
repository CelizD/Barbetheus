import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PublicBookingFlow } from './PublicBookingFlow';

describe('PublicBookingFlow accessibility & step progression (NFR-006, UI_UX_DESIGN_SYSTEM.md §5)', () => {
  it('completes branch -> service -> details/consent -> review -> confirmation with accessible landmarks and validation', () => {
    render(
      <PublicBookingFlow
        displayName="Barbería Clásica"
        tagline="Estilo tradicional"
        bookingPolicyText="Cancela con 2 horas de anticipación."
        branches={[
          { id: 'b1', name: 'Sucursal Roma', timeZone: 'America/Mexico_City', currency: 'MXN' },
        ]}
        services={[
          {
            id: 's1',
            name: 'Corte Clásico',
            description: 'Corte con tijera y navaja',
            durationMinutes: 30,
            priceMinor: 25000,
            currency: 'MXN',
            branchIds: ['b1'],
          },
        ]}
        locale="es"
      />,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Barbería Clásica' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Pasos de reservación' })).toBeInTheDocument();

    // Step 1: Select branch
    fireEvent.click(screen.getByRole('button', { name: /Sucursal Roma/i }));

    // Step 2: Select service (shows duration & formatted MXN price)
    fireEvent.click(screen.getByRole('button', { name: /Corte Clásico/i }));

    // Step 3: Validation error if name empty
    fireEvent.click(screen.getByRole('button', { name: /Revisar reservación/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/Ingresa tu nombre completo/i);

    // Fill name & verify independent marketing checkbox defaults to unchecked (BR-022)
    fireEvent.change(screen.getByLabelText(/Nombre completo/i), {
      target: { value: 'Carlos López' },
    });
    const checkboxes = screen.getAllByRole('checkbox');
    expect(checkboxes[0]).toBeChecked(); // transactional
    expect(checkboxes[1]).not.toBeChecked(); // marketing opt-in

    fireEvent.click(screen.getByRole('button', { name: /Revisar reservación/i }));

    // Step 4: Review displays policy and server-confirmation disclaimer
    expect(screen.getByText(/Cancela con 2 horas de anticipación/i)).toBeInTheDocument();
    expect(
      screen.getByText(/solo queda confirmada tras respuesta del servidor/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Solicitar confirmación/i }));
    expect(screen.getByRole('status')).toHaveTextContent(/Sucursal Roma/i);
  });
});
