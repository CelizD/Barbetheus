import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ClientPortal } from './ClientPortal';

afterEach(cleanup);

describe('ClientPortal (/book/[slug]/client — Wave 1)', () => {
  it('manages appointments, unlocks and redeems digital stamp card free cut, and records referrals', () => {
    render(<ClientPortal slug="barberia-roma" initialLocale="es" />);

    expect(
      screen.getByRole('heading', { level: 1, name: /Portal del Cliente/i }),
    ).toBeInTheDocument();

    // Reschedule & cancel upcoming appointment
    fireEvent.click(screen.getByRole('button', { name: 'Reagendar' }));
    expect(screen.getByRole('status')).toHaveTextContent(/reagendada/i);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByRole('status')).toHaveTextContent(/cancelada/i);

    // Switch to Digital Stamp Card (starts at 9/10 -> +1 unlocks 1 free cut!)
    fireEvent.click(screen.getByRole('tab', { name: /Tarjeta de sellos/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar sello de visita' }));
    expect(screen.getByRole('status')).toHaveTextContent(/desbloqueaste 1 corte gratis/i);
    fireEvent.click(screen.getByRole('button', { name: 'Canjear corte gratis' }));
    expect(screen.getByRole('status')).toHaveTextContent(/Corte gratis canjeado/i);
    // Add one more stamp (non-rollover branch)
    fireEvent.click(screen.getByRole('button', { name: 'Registrar sello de visita' }));
    expect(screen.getByRole('status')).toHaveTextContent(/Sello agregado/i);

    // Switch to Referrals and invite a friend
    fireEvent.click(screen.getByRole('tab', { name: /Referidos/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Copiar código' }));
    expect(screen.getByRole('button', { name: 'Copiado ✓' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Invitar a un amigo'), {
      target: { value: 'Andrés López' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar invitación' }));
    expect(screen.getByText(/Andrés López \(\+150 pts\)/i)).toBeInTheDocument();

    // Switch to VIP & toggle EN across tabs
    fireEvent.click(screen.getByRole('tab', { name: /Puntos y VIP/i }));
    expect(screen.getByText('Club VIP')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
    expect(screen.getByRole('heading', { level: 1, name: /Client Portal/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Stamp card/i }));
    expect(
      screen.getByRole('heading', { level: 2, name: /Digital Stamp Card/i }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Referrals/i }));
    expect(screen.getByText(/Refer a friend/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Reception chat/i }));
    fireEvent.change(screen.getByLabelText('Write a message'), {
      target: { value: 'Arriving in 5 min!' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByText('Arriving in 5 min!')).toBeInTheDocument();
  });
});
