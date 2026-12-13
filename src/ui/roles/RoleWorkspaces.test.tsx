import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BarberStation } from '@/ui/barber/BarberStation';
import { ReceptionDesk } from '@/ui/reception/ReceptionDesk';

afterEach(cleanup);

describe('BarberStation (/barber)', () => {
  it('shows only the selected barber queue and allows starting/completing a service', () => {
    render(<BarberStation initialLocale="es" />);
    const selector = screen.getByLabelText<HTMLSelectElement>('Seleccionar barbero');
    const firstBarber = selector.value;
    const nextBarber = selector.options[1]!.value;
    expect(firstBarber).not.toBe(nextBarber);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Hola, ' + firstBarber }),
    ).toBeInTheDocument();
    const queue = () =>
      within(screen.getByRole('region', { name: 'Mi agenda de hoy' }))
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getAllByRole('cell')[1]?.textContent);
    const firstQueue = queue();
    expect(firstQueue.length).toBeGreaterThan(0);

    // Start and complete next client
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar corte' }));
    expect(screen.getByText(/Servicio iniciado/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Terminar servicio' }));
    expect(screen.getByText(/Servicio terminado/i)).toBeInTheDocument();

    // Switch to the second barber profile.
    fireEvent.change(screen.getByLabelText('Seleccionar barbero'), {
      target: { value: nextBarber },
    });
    expect(
      screen.getByRole('heading', { level: 1, name: 'Hola, ' + nextBarber }),
    ).toBeInTheDocument();
    const secondQueue = queue();
    expect(secondQueue.length).toBeGreaterThan(0);
    expect(secondQueue.every((client) => !firstQueue.includes(client))).toBe(true);

    // Time-clock & leave request (Wave 2)
    fireEvent.click(screen.getByRole('button', { name: 'Marcar salida' }));
    expect(screen.getByText(/Salida laboral registrada/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Marcar entrada' }));
    expect(screen.getByText(/Entrada laboral registrada/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar vacaciones' }));
    expect(screen.getByRole('button', { name: 'Ausencia solicitada ✓' })).toBeDisabled();

    // Mark no-show and toggle locale
    fireEvent.click(screen.getByRole('button', { name: 'No se presentó' }));
    expect(screen.getByText(/Marcado como no se presentó/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
    expect(
      screen.getByRole('heading', { level: 1, name: 'Hello, ' + nextBarber }),
    ).toBeInTheDocument();
  });
});

describe('ReceptionDesk (/reception)', () => {
  it('registers walk-ins, performs check-in, quick checkout, and waitlist offers', () => {
    render(<ReceptionDesk initialLocale="es" />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Mostrador de recepción' }),
    ).toBeInTheDocument();

    // Register walk-in
    fireEvent.change(screen.getByLabelText('Nombre del cliente'), {
      target: { value: 'Synthetic walk-in' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar llegada' }));
    expect(screen.getByText('Synthetic walk-in')).toBeInTheDocument();

    // Check-in scheduled appointment
    const checkin = screen.getByRole('button', { name: 'Check-in' });
    const scheduled = checkin.closest('tr');
    expect(scheduled).not.toBeNull();
    const scheduledName = within(scheduled!)
      .getAllByRole('cell')[1]
      ?.querySelector('strong')?.textContent;
    expect(scheduledName).toBeTruthy();
    fireEvent.click(checkin);
    expect(screen.getByText('Check-in registrado para ' + scheduledName + '.')).toBeInTheDocument();

    // Charge first arrival
    const chargeButtons = screen.getAllByRole('button', { name: 'Cobrar' });
    fireEvent.click(chargeButtons[0]!);
    expect(screen.getByText(/Cobro registrado/i)).toBeInTheDocument();

    // Offer waitlist slot
    const offerButtons = screen.getAllByRole('button', { name: 'Ofertar hueco' });
    fireEvent.click(offerButtons[0]!);
    expect(screen.getByText(/Aviso de hueco enviado/i)).toBeInTheDocument();

    // Toggle to EN locale and test service/barber selects
    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
    expect(
      screen.getByRole('heading', { level: 1, name: 'Reception front desk' }),
    ).toBeInTheDocument();
  });
});
