import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { calculateTipBreakdown } from '@/modules/sales/domain/tips';
import { evaluateRebooking } from '@/modules/crm/domain/rebooking';
import { VIP_MEMBERSHIP_PLANS, redeemVipCredit } from '@/modules/sales/domain/vip-memberships';
import { validateImageFile } from '@/ui/barbers/image-upload';
import { LobbyTvBoard } from '@/ui/tv/LobbyTvBoard';

afterEach(cleanup);

describe('v1.5 Features: Digital Tips, Rebooking, VIP Memberships, Image Upload & Lobby TV', () => {
  it('calculates exact minor-unit digital tips without floating point errors', () => {
    const res = calculateTipBreakdown(35_000, 1_500);
    expect(res.tipMinor).toBe(5_250);
    expect(res.grandTotalMinor).toBe(40_250);
    expect(calculateTipBreakdown(35_000, 0).tipMinor).toBe(0);
    expect(() => calculateTipBreakdown(-10, 1_000)).toThrow();
    expect(() => calculateTipBreakdown(10_000, 6_000)).toThrow();
  });

  it('evaluates rebooking status and generates personalized WhatsApp nudges', () => {
    const overdue = evaluateRebooking({
      clientName: 'Ricardo Mendoza',
      preferredBarber: 'Sofía G.',
      daysSinceLastVisit: 22,
      locale: 'es',
    });
    expect(overdue.status).toBe('overdue');
    expect(overdue.whatsappMessage).toContain('Ricardo');
    expect(overdue.whatsappMessage).toContain('Sofía G.');

    const dueSoon = evaluateRebooking({
      clientName: 'Sebastián Ortiz',
      preferredBarber: 'Mateo R.',
      daysSinceLastVisit: 19,
      locale: 'en',
    });
    expect(dueSoon.status).toBe('due_soon');
    expect(dueSoon.whatsappMessage).toContain('19 days');

    const onTrack = evaluateRebooking({
      clientName: 'Diego Morales',
      preferredBarber: 'Mateo R.',
      daysSinceLastVisit: 3,
    });
    expect(onTrack.status).toBe('on_track');
  });

  it('redeems VIP monthly credits and falls back to full price when empty', () => {
    expect(VIP_MEMBERSHIP_PLANS).toHaveLength(3);
    expect(redeemVipCredit(2, 35_000)).toEqual({
      redeemed: true,
      remainingCredits: 1,
      chargeDueMinor: 0,
    });
    expect(redeemVipCredit(0, 35_000)).toEqual({
      redeemed: false,
      remainingCredits: 0,
      chargeDueMinor: 35_000,
    });
  });

  it('validates allowed image MIME types and max file size', () => {
    expect(validateImageFile({ type: 'image/jpeg', size: 120_000 }).ok).toBe(true);
    expect(validateImageFile({ type: 'image/png', size: 500_000 }, 'en').ok).toBe(true);
    expect(validateImageFile({ type: 'image/svg+xml', size: 1000 }).ok).toBe(false);
    expect(validateImageFile({ type: 'image/jpeg', size: 5 * 1024 * 1024 }).ok).toBe(false);
  });

  it('renders LobbyTvBoard with chairs, upcoming queue, ranking, QR, and EN toggle', () => {
    render(<LobbyTvBoard slug="barberia-roma" />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Barbería Roma Clásica' }),
    ).toBeInTheDocument();
    expect(screen.getByText('En silla ahora')).toBeInTheDocument();
    expect(screen.getByText('Siguientes turnos')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'QR /book/barberia-roma' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
    expect(screen.getByText('In chair now')).toBeInTheDocument();
    expect(screen.getByText('Up next')).toBeInTheDocument();
  });
});
