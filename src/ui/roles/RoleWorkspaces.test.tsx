import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { OwnerModules } from '@/ui/admin/OwnerModules';
import { BarberStation } from '@/ui/barber/BarberStation';
import { ReceptionDesk } from '@/ui/reception/ReceptionDesk';

afterEach(cleanup);

describe('OwnerModules (CRM, Catalog, Marketing, Messaging, Settings)', () => {
  it('renders CRM, filters clients, and adds a new client', () => {
    render(<OwnerModules section="crm" locale="es" branchName="Sucursal Roma Norte" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Clientes y CRM' })).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Nombre, teléfono o barbero...'), {
      target: { value: 'Diego' },
    });
    expect(screen.getByText('Diego Morales')).toBeInTheDocument();
    expect(screen.queryByText('Alejandro Silva')).not.toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Nombre, teléfono o barbero...'), {
      target: { value: '' },
    });
    fireEvent.change(screen.getByPlaceholderText('Nombre completo'), {
      target: { value: 'Luis Ramírez' },
    });
    fireEvent.change(screen.getByPlaceholderText('+52 55 0000 0000'), {
      target: { value: '+52 55 9999 1234' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar' }));
    expect(screen.getByText('Luis Ramírez')).toBeInTheDocument();
  });

  it('renders Catalog, toggles service visibility, and creates a new barber account', () => {
    render(<OwnerModules section="catalog" locale="es" branchName="Sucursal Roma Norte" />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Servicios y equipo' }),
    ).toBeInTheDocument();
    const pauseButtons = screen.getAllByRole('button', { name: 'Pausar' });
    expect(pauseButtons.length).toBeGreaterThan(0);
    fireEvent.click(pauseButtons[0]!);
    expect(screen.getByText('Pausado')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Nombre completo'), {
      target: { value: 'Andrés Navaja' },
    });
    fireEvent.change(screen.getByLabelText('Correo de acceso'), {
      target: { value: 'andres@barberia.com' },
    });
    fireEvent.change(screen.getByLabelText('Contraseña'), {
      target: { value: 'Barbero2026!' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Crear acceso' }));
    expect(screen.getAllByText('Andrés Navaja').length).toBeGreaterThan(0);
  });

  it('renders Marketing, toggles promos, issues gift cards, and notifies waitlist', () => {
    render(<OwnerModules section="marketing" locale="es" branchName="Sucursal Roma Norte" />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Marketing y promociones' }),
    ).toBeInTheDocument();

    const activeButtons = screen.getAllByRole('button', { name: 'Activa' });
    fireEvent.click(activeButtons[0]!);
    expect(screen.getByRole('button', { name: 'Pausada' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Destinatario de tarjeta de regalo'), {
      target: { value: 'Carlos Mendoza' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Emitir' }));
    expect(screen.getByText('Carlos Mendoza')).toBeInTheDocument();

    const offerButtons = screen.getAllByRole('button', { name: 'Ofertar hueco' });
    fireEvent.click(offerButtons[0]!);
    expect(screen.getByText('Notificado')).toBeInTheDocument();
  });

  it('renders Messaging rules and toggles automation state', () => {
    render(<OwnerModules section="messaging" locale="en" branchName="Roma Norte" />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'WhatsApp & automated alerts' }),
    ).toBeInTheDocument();
    const enabledButtons = screen.getAllByRole('button', { name: 'Enabled' });
    fireEvent.click(enabledButtons[0]!);
    expect(screen.getAllByRole('button', { name: 'Disabled' }).length).toBeGreaterThanOrEqual(2);
  });

  it('renders Settings and saves shop configuration', () => {
    render(<OwnerModules section="settings" locale="es" branchName="Sucursal Roma Norte" />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Configuración de tu barbería' }),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nombre comercial'), {
      target: { value: 'Barbería Roma Premium' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(screen.getByText('Cambios guardados correctamente.')).toBeInTheDocument();
  });
});

describe('BarberStation (/barber)', () => {
  it('shows only the selected barber queue and allows starting/completing a service', () => {
    render(<BarberStation initialLocale="es" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Hola, Mateo R.' })).toBeInTheDocument();
    expect(screen.getAllByText('Diego Morales').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Alejandro Silva')).not.toBeInTheDocument();

    // Start and complete next client
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar corte' }));
    expect(screen.getByText(/Servicio iniciado/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Terminar servicio' }));
    expect(screen.getByText(/Servicio terminado/i)).toBeInTheDocument();

    // Switch barber profile to Carlos V.
    fireEvent.change(screen.getByLabelText('Seleccionar barbero'), {
      target: { value: 'Carlos V.' },
    });
    expect(screen.getByRole('heading', { level: 1, name: 'Hola, Carlos V.' })).toBeInTheDocument();
    expect(screen.getAllByText('Alejandro Silva').length).toBeGreaterThanOrEqual(1);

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
    expect(screen.getByRole('heading', { level: 1, name: 'Hello, Carlos V.' })).toBeInTheDocument();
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
      target: { value: 'Mauricio Delgado' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar llegada' }));
    expect(screen.getByText('Mauricio Delgado')).toBeInTheDocument();

    // Check-in scheduled appointment
    fireEvent.click(screen.getByRole('button', { name: 'Check-in' }));
    expect(screen.getByText(/Check-in registrado para Diego Morales/i)).toBeInTheDocument();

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

  it('renders OwnerModules in English across CRM, catalog, marketing, and settings', () => {
    const { rerender } = render(<OwnerModules section="crm" locale="en" branchName="Roma Norte" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Clients & CRM' })).toBeInTheDocument();

    rerender(<OwnerModules section="catalog" locale="en" branchName="Roma Norte" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Services & team' })).toBeInTheDocument();

    rerender(<OwnerModules section="marketing" locale="en" branchName="Roma Norte" />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Marketing & promotions' }),
    ).toBeInTheDocument();

    rerender(<OwnerModules section="settings" locale="en" branchName="Roma Norte" />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Barbershop settings' }),
    ).toBeInTheDocument();
  });
});
